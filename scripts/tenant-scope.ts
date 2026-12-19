import { existsSync, statSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import * as ts from "typescript7/ast";
import type { Checker, Program, Snapshot, Symbol as SyncSymbol } from "typescript7/sync";
import { API, SymbolFlags, flattenDiagnosticMessage } from "typescript7/sync";

/**
 * The opened compiler session (TS 7.1 API, plan 119). Programs and checkers only
 * exist inside a snapshot, so the session owns both and every caller disposes it.
 */
export interface CompilerSession {
  api: API;
  snapshot: Snapshot;
  program: Program;
  checker: Checker;
}

export type ScopeKind =
  "tenant-bound" | "tenant-keyed" | "global" | "pure" | "delegated" | "adapter" | "container";

export interface ScopeEntry {
  id: string;
  kind: ScopeKind;
  contract: string;
  tests: readonly string[];
}

export interface TenantScopeManifest {
  exports: readonly ScopeEntry[];
  httpRoutes: readonly ScopeEntry[];
  mcpTools: readonly ScopeEntry[];
  cliCommands: readonly ScopeEntry[];
}

export interface TenantScopeInventory {
  exports: string[];
  httpRoutes: string[];
  mcpTools: string[];
  cliCommands: string[];
  issues: string[];
}

export interface ExportModule {
  surface: string;
  file: string;
}

const ROOT_FILES = [
  "packages/storage/src/index.ts",
  "packages/server/src/index.ts",
  "apps/cli/src/cli.ts",
  "packages/server/src/server.ts",
  "packages/server/src/read-surface.ts",
  "packages/server/src/reports.ts",
  "packages/server/src/workspaces.ts",
  "packages/server/src/membership-admin.ts",
];

const EXPORT_MODULES: readonly ExportModule[] = [
  { surface: "storage", file: "packages/storage/src/index.ts" },
  { surface: "server", file: "packages/server/src/index.ts" },
  { surface: "cli", file: "apps/cli/src/cli.ts" },
  { surface: "mcpHost", file: "apps/mcp/src/index.ts" },
];

/**
 * Opens one snapshot over `files` and always disposes it: leaving a snapshot
 * open keeps the compiler process and its retained source files alive.
 */
export function withCompilerSession<T>(
  root: string,
  files: readonly string[],
  use: (session: CompilerSession) => T,
): T {
  const api = new API();
  let snapshot: CompilerSession["snapshot"] | undefined;
  try {
    const configPath = resolve(root, "tsconfig.json");
    const config = api.readConfigFile(configPath);
    const parsed = api.parseJsonConfigFileContent(config.config, { configFileName: configPath });
    if (config.error !== undefined || parsed.errors.length > 0) {
      throw new Error("tsconfig.json could not be parsed");
    }
    snapshot = api.createSnapshot({
      createPrograms: [{ rootFiles: files, compilerOptions: parsed.options }],
    });
    const project = snapshot.getProjects()[0];
    if (project === undefined) throw new Error("compiler snapshot created no project");
    return use({ api, snapshot, program: project.program, checker: project.checker });
  } finally {
    snapshot?.dispose();
    api.close();
  }
}

function sourceFile(program: Program, root: string, file: string): ts.SourceFile | undefined {
  const absolute = resolve(root, file);
  const name = program.getSourceFileNames().find((candidate) => resolve(candidate) === absolute);
  return name === undefined ? undefined : program.getSourceFile(name);
}

/** A node has a numeric `kind`; declaration names may also be `{}` or null. */
function isNode(value: unknown): value is ts.Node {
  return typeof value === "object" && value !== null && typeof (value as ts.Node).kind === "number";
}

function propertyName(name: ts.PropertyName | undefined): string | undefined {
  if (name === undefined) return undefined;
  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  if (ts.isComputedPropertyName(name) && ts.isStringLiteral(name.expression)) {
    return name.expression.text;
  }
  return undefined;
}

function isPrivateOrProtected(node: ts.Node): boolean {
  const modifiers = ts.canHaveModifiers(node) ? node.modifiers : undefined;
  const hasPrivateOrProtectedModifier =
    modifiers?.some(
      (modifier) =>
        modifier.kind === ts.SyntaxKind.PrivateKeyword ||
        modifier.kind === ts.SyntaxKind.ProtectedKeyword,
    ) ?? false;
  const name = "name" in node ? node.name : undefined;
  return hasPrivateOrProtectedModifier || (isNode(name) && ts.isPrivateIdentifier(name));
}

function unwrapExpression(expression: ts.Expression): ts.Expression {
  if (
    ts.isAsExpression(expression) ||
    ts.isTypeAssertion(expression) ||
    ts.isSatisfiesExpression(expression) ||
    ts.isParenthesizedExpression(expression) ||
    ts.isNonNullExpression(expression)
  ) {
    return unwrapExpression((expression as ts.AsExpression).expression);
  }
  if (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.expression.getText() === "Object" &&
    expression.expression.name.text === "freeze"
  ) {
    const firstArgument = expression.arguments.at(0);
    if (firstArgument !== undefined) return unwrapExpression(firstArgument);
  }
  return expression;
}

function collectObjectMembers(
  object: ts.ObjectLiteralExpression,
  prefix: string,
  paths: string[],
  issues: string[],
): void {
  for (const member of object.properties) {
    if (ts.isSpreadAssignment(member)) {
      issues.push(`cannot enumerate spread member in exported object ${prefix}`);
      continue;
    }
    if (!("name" in member)) continue;
    const name = propertyName(member.name);
    if (name === undefined || name.startsWith("#")) {
      issues.push(`cannot enumerate computed member in exported object ${prefix}`);
      continue;
    }
    const id = `${prefix}.${name}`;
    paths.push(id);
    if (ts.isPropertyAssignment(member)) {
      const initializer = unwrapExpression(member.initializer);
      if (ts.isObjectLiteralExpression(initializer)) {
        collectObjectMembers(initializer, id, paths, issues);
      }
    }
  }
}

function collectDeclarationMembers(
  declaration: ts.Node,
  prefix: string,
  paths: string[],
  issues: string[],
): void {
  if (ts.isClassDeclaration(declaration) || ts.isClassExpression(declaration)) {
    for (const member of declaration.members) {
      if (ts.isConstructorDeclaration(member)) {
        for (const parameter of member.parameters) {
          if (
            !ts.isParameterPropertyDeclaration(parameter, member) ||
            isPrivateOrProtected(parameter)
          ) {
            continue;
          }
          if (!ts.isIdentifier(parameter.name)) {
            issues.push(
              `cannot enumerate constructor parameter property in exported class ${prefix}`,
            );
            continue;
          }
          paths.push(`${prefix}.${parameter.name.text}`);
        }
        continue;
      }
      if (isPrivateOrProtected(member)) continue;
      const memberName = "name" in member ? member.name : undefined;
      const name =
        isNode(memberName) && ts.isPropertyName(memberName) ? propertyName(memberName) : undefined;
      if (name === undefined) {
        issues.push(`cannot enumerate computed class member in exported class ${prefix}`);
        continue;
      }
      const id = `${prefix}.${name}`;
      paths.push(id);
      if (ts.isPropertyDeclaration(member) && member.initializer !== undefined) {
        const initializer = unwrapExpression(member.initializer);
        if (ts.isObjectLiteralExpression(initializer)) {
          collectObjectMembers(initializer, id, paths, issues);
        }
      }
    }
    return;
  }
  if (ts.isEnumDeclaration(declaration)) {
    for (const member of declaration.members) {
      const name = propertyName(member.name);
      if (name === undefined) {
        issues.push(`cannot enumerate computed enum member in exported enum ${prefix}`);
      } else {
        paths.push(`${prefix}.${name}`);
      }
    }
    return;
  }
  if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
    const initializer = unwrapExpression(declaration.initializer);
    if (ts.isObjectLiteralExpression(initializer)) {
      collectObjectMembers(initializer, prefix, paths, issues);
    }
  }
}

export function collectExportPaths(
  session: CompilerSession,
  root: string,
  modules: readonly ExportModule[],
): { paths: string[]; issues: string[] } {
  const { checker, program } = session;
  const paths: string[] = [];
  const issues: string[] = [];
  for (const module of modules) {
    const file = sourceFile(program, root, module.file);
    if (file === undefined) {
      issues.push(`missing export entrypoint ${module.file}`);
      continue;
    }
    const moduleSymbol = checker.getSymbolAtLocation(file);
    if (moduleSymbol === undefined) {
      issues.push(`cannot resolve export entrypoint ${module.file}`);
      continue;
    }
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      const target =
        exported.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
      if (!(target.flags & SymbolFlags.Value)) continue;
      const id = `${module.surface}.${exported.name}`;
      paths.push(id);
      // Declarations are handles here: only `resolve()` returns a real AST node.
      const declaration = target.declarations?.[0]?.resolve();
      if (declaration !== undefined) collectDeclarationMembers(declaration, id, paths, issues);
    }
  }
  return { paths: [...new Set(paths)].sort(), issues };
}

function functionBody(source: ts.SourceFile, name: string): ts.ConciseBody | undefined {
  let body: ts.ConciseBody | undefined;
  function visit(node: ts.Node): void {
    if (ts.isFunctionDeclaration(node) && node.name?.text === name && node.body !== undefined) {
      body = node.body;
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name) {
      const initializer = node.initializer;
      if (
        initializer !== undefined &&
        (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))
      ) {
        body = initializer.body;
        return;
      }
    }
    if (body === undefined) node.forEachChild(visit);
  }
  visit(source);
  return body;
}

function expressionString(
  expression: ts.Expression,
  checker: Checker,
  seen: Set<SyncSymbol> = new Set(),
): string | undefined {
  const node = unwrapExpression(expression);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let value = node.head.text;
    for (const span of node.templateSpans) {
      const part = expressionString(span.expression, checker, seen);
      if (part === undefined) return undefined;
      value += part + span.literal.text;
    }
    return value;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = expressionString(node.left, checker, seen);
    const right = expressionString(node.right, checker, seen);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  if (!ts.isIdentifier(node)) return undefined;
  const raw = checker.getSymbolAtLocation(node);
  if (raw === undefined) return undefined;
  const symbol = raw.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(raw) : raw;
  const declaration = (symbol.valueDeclaration ?? symbol.declarations?.[0])?.resolve();
  if (
    declaration === undefined ||
    !ts.isVariableDeclaration(declaration) ||
    declaration.initializer === undefined
  ) {
    return undefined;
  }
  if (seen.has(symbol)) return undefined;
  seen.add(symbol);
  try {
    return expressionString(declaration.initializer, checker, seen);
  } finally {
    seen.delete(symbol);
  }
}

function comparisonValue(node: ts.Expression, identifier: string): ts.Expression | undefined {
  if (!ts.isBinaryExpression(node)) return undefined;
  if (
    node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken &&
    node.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsToken
  ) {
    return undefined;
  }
  if (ts.isIdentifier(node.left) && node.left.text === identifier) return node.right;
  if (ts.isIdentifier(node.right) && node.right.text === identifier) return node.left;
  return undefined;
}

function collectPathMatchers(
  node: ts.Node,
  checker: Checker,
  paths: Set<string>,
  prefixes: Set<string>,
  issues: string[],
): void {
  const direct = comparisonValue(node as ts.Expression, "path");
  if (direct !== undefined) {
    const value = expressionString(direct, checker);
    if (value === undefined)
      issues.push(`cannot resolve HTTP path comparison at ${node.getSourceFile()?.fileName}`);
    else paths.add(`http:path:${value}`);
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const receiver = node.expression.expression;
    if (
      ts.isIdentifier(receiver) &&
      receiver.text === "path" &&
      node.expression.name.text === "startsWith"
    ) {
      const issue = `cannot resolve HTTP path prefix at ${node.getSourceFile()?.fileName}`;
      const argument = node.arguments.at(0);
      if (argument === undefined) {
        issues.push(issue);
      } else {
        const value = expressionString(argument, checker);
        if (value === undefined) {
          issues.push(issue);
        } else {
          prefixes.add(`http:prefix:${value}`);
        }
      }
    }
  }
  node.forEachChild((child) => {
    collectPathMatchers(child, checker, paths, prefixes, issues);
  });
}

function collectWorkspaceGrammar(
  source: ts.SourceFile,
  paths: Set<string>,
  issues: string[],
): void {
  const body = functionBody(source, "parseWorkspaceRoute");
  if (body === undefined) {
    issues.push("cannot find packages/server/src/workspaces.ts parseWorkspaceRoute");
    return;
  }
  function visit(node: ts.Node): void {
    if (ts.isPropertyAssignment(node) && propertyName(node.name) === "kind") {
      if (ts.isStringLiteral(node.initializer)) {
        paths.add(`http:workspace-kind:${node.initializer.text}`);
      }
    }
    if (ts.isBinaryExpression(node)) {
      const segment = comparisonValue(node, "sub");
      if (segment !== undefined && ts.isStringLiteral(segment)) {
        paths.add(`http:workspace-segment:${segment.text}`);
      }
    }
    node.forEachChild(visit);
  }
  visit(body);
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(declaration.name) &&
        declaration.name.text === "ITEM_KINDS" &&
        declaration.initializer !== undefined &&
        ts.isArrayLiteralExpression(unwrapExpression(declaration.initializer))
      ) {
        const items = unwrapExpression(declaration.initializer) as ts.ArrayLiteralExpression;
        for (const item of items.elements) {
          if (ts.isStringLiteral(item)) paths.add(`http:workspace-item-kind:${item.text}`);
          else issues.push("cannot enumerate workspace item kind");
        }
      }
    }
  }
}

function collectMcpTools(source: ts.SourceFile, issues: string[]): string[] {
  const body = functionBody(source, "listTools");
  if (body === undefined) {
    issues.push("cannot find packages/server/src/mcp.ts listTools");
    return [];
  }
  const tools: string[] = [];
  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === "tools" &&
      node.expression.name.text === "push"
    ) {
      for (const argument of node.arguments) {
        if (!ts.isObjectLiteralExpression(argument)) {
          issues.push("cannot enumerate dynamic MCP tool definition");
          continue;
        }
        const name = argument.properties.find(
          (property) => ts.isPropertyAssignment(property) && propertyName(property.name) === "name",
        );
        if (!name || !ts.isPropertyAssignment(name) || !ts.isStringLiteral(name.initializer)) {
          issues.push("cannot enumerate MCP tool name");
        } else {
          tools.push(`mcp:${name.initializer.text}`);
        }
      }
    }
    node.forEachChild(visit);
  }
  visit(body);
  return [...new Set(tools)].sort();
}

function collectCliCommands(source: ts.SourceFile, issues: string[]): string[] {
  const body = functionBody(source, "runCli");
  if (body === undefined) {
    issues.push("cannot find apps/cli/src/cli.ts runCli");
    return [];
  }
  const commands = new Set<string>();
  const groups = new Set<string>();
  const actions = new Set<string>();
  function scan(condition: ts.Node): void {
    if (ts.isBinaryExpression(condition)) {
      for (const identifier of ["group", "action"]) {
        const value = comparisonValue(condition, identifier);
        if (value === undefined) continue;
        if (ts.isStringLiteral(value)) {
          if (identifier === "group") groups.add(value.text);
          else actions.add(value.text);
        } else {
          issues.push(`non-literal CLI ${identifier} comparison`);
        }
      }
    }
    condition.forEachChild(scan);
  }
  function visit(node: ts.Node): void {
    if (
      ts.isSwitchStatement(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "group" || node.expression.text === "action")
    ) {
      issues.push(`unsupported CLI ${node.expression.text} switch dispatch`);
    }
    if (ts.isIfStatement(node)) {
      groups.clear();
      actions.clear();
      scan(node.expression);
      const groupList = [...groups];
      const actionList = [...actions];
      if (
        (groupList.length > 0 || actionList.length > 0) &&
        (groupList.length === 0 || actionList.length === 0)
      ) {
        issues.push("cannot enumerate CLI command without a literal group/action pair");
      }
      for (const group of groupList) {
        for (const action of actionList) commands.add(`cli:${group} ${action}`);
      }
    }
    node.forEachChild(visit);
  }
  visit(body);
  return [...commands].sort();
}

function collectHttpRoutes(session: CompilerSession, root: string, issues: string[]): string[] {
  const { checker, program } = session;
  const paths = new Set<string>();
  const prefixes = new Set<string>();
  const routeFiles = [
    "packages/server/src/server.ts",
    "packages/server/src/read-surface.ts",
    "packages/server/src/reports.ts",
    "packages/server/src/workspaces.ts",
    "packages/server/src/membership-admin.ts",
  ];
  const requiredHelpers = new Set([
    "createResearchServer",
    "isReadPath",
    "handleReadRoute",
    "isWorkspacePath",
    "parseWorkspaceRoute",
    "handleWorkspaceRoute",
    "isMembershipAdminPath",
    "parseMemberId",
    "handleMembershipAdmin",
  ]);
  const routeFunctions = new Set(requiredHelpers);
  const dispatcherTargets = new Set<string>();
  const server = sourceFile(program, root, "packages/server/src/server.ts");
  const dispatcher =
    server === undefined ? undefined : functionBody(server, "createResearchServer");
  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const name = ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isPropertyAccessExpression(node.expression)
          ? node.expression.name.text
          : "";
      const forwardsPath = node.arguments.some((argument) => {
        if (ts.isIdentifier(argument)) return argument.text === "path";
        return (
          name.startsWith("handle") &&
          ts.isObjectLiteralExpression(argument) &&
          argument.properties.some((property) => {
            if (ts.isShorthandPropertyAssignment(property)) {
              return ts.isIdentifier(property.name) && property.name.text === "path";
            }
            return (
              ts.isPropertyAssignment(property) &&
              propertyName(property.name) === "path" &&
              ts.isIdentifier(property.initializer) &&
              property.initializer.text === "path"
            );
          })
        );
      });
      if (forwardsPath || name.startsWith("handle")) {
        if (name === "") {
          issues.push("cannot enumerate HTTP dispatcher target receiving path");
        } else {
          routeFunctions.add(name);
          dispatcherTargets.add(name);
          paths.add(`http:dispatcher:${name}`);
        }
      }
    }
    node.forEachChild(visit);
  }
  if (dispatcher === undefined) {
    issues.push("cannot find packages/server/src/server.ts createResearchServer");
  } else {
    visit(dispatcher);
  }

  const found = new Set<string>();
  for (const relativePath of routeFiles) {
    const source = sourceFile(program, root, relativePath);
    if (source === undefined) {
      issues.push(`missing HTTP route module ${relativePath}`);
      continue;
    }
    for (const name of routeFunctions) {
      const body = functionBody(source, name);
      if (body !== undefined) {
        found.add(name);
        collectPathMatchers(body, checker, paths, prefixes, issues);
      }
    }
    if (relativePath.endsWith("workspaces.ts")) collectWorkspaceGrammar(source, paths, issues);
  }
  for (const name of requiredHelpers) {
    if (!found.has(name)) issues.push(`cannot find HTTP route helper ${name}`);
  }
  for (const name of dispatcherTargets) {
    if (!found.has(name)) issues.push(`cannot find HTTP dispatcher target ${name}`);
  }
  return [...paths, ...prefixes].sort();
}

export function collectTenantScopeInventory(
  root: string,
  modules: readonly ExportModule[] = EXPORT_MODULES,
): TenantScopeInventory {
  const files = [...new Set([...ROOT_FILES, ...modules.map((module) => module.file)])].map((file) =>
    resolve(root, file),
  );
  const empty: TenantScopeInventory = {
    exports: [],
    httpRoutes: [],
    mcpTools: [],
    cliCommands: [],
    issues: [],
  };
  try {
    return withCompilerSession(root, files, (session) => {
      const { program } = session;
      const issues: string[] = [];
      for (const file of files) {
        const name = program.getSourceFileNames().find((n) => resolve(n) === file);
        if (name === undefined) continue;
        for (const diagnostic of program.getSyntacticDiagnostics(name)) {
          issues.push(`${relative(root, file)}: ${flattenDiagnosticMessage(diagnostic, " ")}`);
        }
      }
      const exports = collectExportPaths(session, root, modules);
      issues.push(...exports.issues);
      const httpRoutes = collectHttpRoutes(session, root, issues);
      const mcpSource = sourceFile(program, root, "packages/server/src/mcp.ts");
      const cliSource = sourceFile(program, root, "apps/cli/src/cli.ts");
      const mcpTools = mcpSource === undefined ? [] : collectMcpTools(mcpSource, issues);
      if (mcpSource === undefined) issues.push("missing MCP module packages/server/src/mcp.ts");
      const cliCommands = cliSource === undefined ? [] : collectCliCommands(cliSource, issues);
      if (cliSource === undefined) issues.push("missing CLI module apps/cli/src/cli.ts");
      return {
        exports: exports.paths,
        httpRoutes,
        mcpTools,
        cliCommands,
        issues: [...new Set(issues)].sort(),
      };
    });
  } catch (error: unknown) {
    // An unreadable config or a failed compiler session is a finding, not a crash.
    const message = error instanceof Error ? error.message : String(error);
    return { ...empty, issues: [`cannot open compiler session: ${message}`] };
  }
}

export function validateTenantScopeManifest(
  inventory: TenantScopeInventory,
  manifest: TenantScopeManifest,
  root: string,
): string[] {
  const findings = [...inventory.issues];
  const surfaces: ReadonlyArray<{
    name: keyof TenantScopeManifest;
    entries: readonly ScopeEntry[];
    actual: readonly string[];
  }> = [
    { name: "exports", entries: manifest.exports, actual: inventory.exports },
    { name: "httpRoutes", entries: manifest.httpRoutes, actual: inventory.httpRoutes },
    { name: "mcpTools", entries: manifest.mcpTools, actual: inventory.mcpTools },
    { name: "cliCommands", entries: manifest.cliCommands, actual: inventory.cliCommands },
  ];
  for (const surface of surfaces) {
    const { name: surfaceName, entries, actual } = surface;
    const classified = new Map<string, ScopeEntry>();
    const allowedKinds: readonly ScopeKind[] = [
      "tenant-bound",
      "tenant-keyed",
      "global",
      "pure",
      "delegated",
      "adapter",
      "container",
    ];
    for (const entry of entries) {
      if (classified.has(entry.id))
        findings.push(`duplicate ${surfaceName} classification ${entry.id}`);
      classified.set(entry.id, entry);
      if (!entry.id.trim()) findings.push(`empty ${surfaceName} classification id`);
      if (!allowedKinds.includes(entry.kind)) {
        findings.push(`invalid scope kind for ${surfaceName} ${entry.id}: ${String(entry.kind)}`);
      }
      if (!entry.contract.trim())
        findings.push(`missing scope contract for ${surfaceName} ${entry.id}`);
      if (entry.tests.length === 0)
        findings.push(`missing behavior test for ${surfaceName} ${entry.id}`);
      for (const test of entry.tests) {
        if (!test.trim()) {
          findings.push(`missing behavior test for ${surfaceName} ${entry.id}: empty path`);
          continue;
        }
        const absolute = resolve(root, test);
        const fromRoot = relative(resolve(root), absolute);
        if (fromRoot === ".." || fromRoot.startsWith(`..${sep}`) || fromRoot.startsWith(sep)) {
          findings.push(
            `behavior test path escapes repository for ${surfaceName} ${entry.id}: ${test}`,
          );
          // eslint-disable-next-line security/detect-non-literal-fs-filename -- `test` is a trusted manifest literal validated to stay inside the repo
        } else if (!existsSync(absolute) || !statSync(absolute).isFile()) {
          findings.push(`missing behavior test for ${surfaceName} ${entry.id}: ${test}`);
        }
      }
    }
    const actualSet = new Set(actual);
    for (const id of actualSet) {
      if (!classified.has(id)) findings.push(`unclassified ${surfaceName} entry ${id}`);
    }
    for (const id of classified.keys()) {
      if (!actualSet.has(id)) findings.push(`stale ${surfaceName} classification ${id}`);
    }
  }
  return [...new Set(findings)].sort();
}

export function checkTenantScope(
  root: string,
  manifest: TenantScopeManifest,
): {
  inventory: TenantScopeInventory;
  findings: string[];
} {
  const inventory = collectTenantScopeInventory(root);
  return { inventory, findings: validateTenantScopeManifest(inventory, manifest, root) };
}
