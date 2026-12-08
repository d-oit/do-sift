import { TENANT_SCOPE_MANIFEST } from "./tenant-scope-manifest.js";
import { checkTenantScope } from "./tenant-scope.js";

const { inventory, findings } = checkTenantScope(process.cwd(), TENANT_SCOPE_MANIFEST);
if (findings.length > 0) {
  console.error(`tenant-scope: FAIL (${findings.length} findings)`);
  for (const finding of findings) console.error(`  ${finding}`);
  process.exitCode = 1;
} else {
  console.log(
    `tenant-scope: PASS (${inventory.exports.length} exports, ${inventory.httpRoutes.length} HTTP routes, ${inventory.mcpTools.length} MCP tools, ${inventory.cliCommands.length} CLI commands)`,
  );
}
