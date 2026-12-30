export function createReporter(name = "case") {
  const failures = [];
  const ok = (cond, message) => {
    if (cond) {
      console.log("OK", message);
      return true;
    }
    failures.push(message);
    console.log("FAIL", message);
    return false;
  };
  const finish = (marker = null) => {
    if (failures.length > 0) {
      console.log(`${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_FAIL (${failures.length})`);
      process.exitCode = 1;
      return false;
    }
    if (marker) console.log(marker);
    return true;
  };
  return { ok, finish, failures };
}

export function assert(cond, message) {
  if (!cond) throw new Error("ASSERT: " + message);
}
