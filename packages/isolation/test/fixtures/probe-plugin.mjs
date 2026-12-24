// ISO-04/05 fixture: a well-behaved plugin that only uses brokered capabilities.
export function createProbePlugin(ctx) {
  let context = ctx;
  let active = false;
  return {
    activate(next) {
      active = true;
      context = next;
      context.logger.info("probe.activated");
      context.events.emit("probe.activated", { plugin: context.pluginName });
    },
    deactivate() {
      active = false;
    },
    probeState() {
      return {
        active,
        pluginName: context.pluginName,
        kind: context.kind,
        config: context.config,
        resolverType: typeof context.secrets.resolve,
      };
    },
    async fetchSecret(name) {
      return context.secrets.resolve(name);
    },
    assertHost(host) {
      context.network.assertHostAllowed(host);
      return { allowed: true };
    },
    async guardrailCheck(request) {
      return context.guardrails.check(request);
    },
  };
}
