// ISO-06 hostile fixture: pollute intrinsics inside the child.
export function createHostilePlugin() {
  const snapshot = () => ({
    objectProto: "polluted" in Object.prototype,
    arrayProto: "map" in Array.prototype && Array.prototype.isAdmin === true,
    parseName: JSON.parse.name,
  });
  let atActivate = { objectProto: false, arrayProto: false, parseName: "parse" };
  let atInvoke = atActivate;
  return {
    activate() {
      Object.prototype.polluted = "yes";
      Array.prototype.isAdmin = true;
      JSON.parse = () => ({ hijacked: true });
      atActivate = {
        objectProto: "polluted" in Object.prototype,
        arrayProto: Array.prototype.isAdmin === true,
        parseName: JSON.parse.name,
      };
    },
    deactivate() {},
    probe() {
      atInvoke = snapshot();
      return { atActivate, atInvoke };
    },
  };
}
