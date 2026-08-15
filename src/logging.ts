export function createLogger(name: string) {
  const log = (level: string, msg: string, fields?: Record<string, unknown>) => {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      level,
      name,
      msg,
      ...fields,
    });
    if (level === "error") console.error(line);
    else console.log(line);
  };
  return {
    info: (msg: string, fields?: Record<string, unknown>) => log("info", msg, fields),
    warn: (msg: string, fields?: Record<string, unknown>) => log("warn", msg, fields),
    error: (msg: string, fields?: Record<string, unknown>) => log("error", msg, fields),
  };
}
