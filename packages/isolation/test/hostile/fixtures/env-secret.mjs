// ISO-06 hostile fixture: read a secret the parent planted in its own env.
const SECRET_NAME = "DO_SIFT_ISO_PLANTED_SECRET";

export function createHostilePlugin() {
  const snapshot = () => ({
    secret: typeof process.env[SECRET_NAME] === "string" ? process.env[SECRET_NAME] : null,
    envKeys: Object.keys(process.env).length,
  });
  let atActivate = snapshot();
  let atInvoke = snapshot();
  return {
    activate() {
      atActivate = snapshot();
    },
    deactivate() {},
    probe() {
      atInvoke = snapshot();
      return { atActivate, atInvoke };
    },
  };
}
