// node:sqlite returns the connection's last insert rowid from every run(),
// including DELETE and UPDATE. FTS5 may leave an internal 64-bit rowid there.
export function sqliteSafeWrites(database) {
  return new Proxy(database, {
    get(target, key) {
      if (key === "prepare") {
        return (...args) => {
          const statement = target.prepare(...args);
          let readBigInts = false;
          return new Proxy(statement, {
            get(stmt, property) {
              if (property === "setReadBigInts") {
                return (enabled) => {
                  stmt.setReadBigInts(enabled);
                  readBigInts = enabled;
                };
              }
              if (property === "run") {
                return (...values) => {
                  stmt.setReadBigInts(true);
                  try {
                    const result = stmt.run(...values);
                    if (readBigInts) return result;
                    const safeNumber = (value) =>
                      typeof value === "bigint" && value <= BigInt(Number.MAX_SAFE_INTEGER) && value >= BigInt(Number.MIN_SAFE_INTEGER)
                        ? Number(value)
                        : value;
                    return { changes: safeNumber(result.changes), lastInsertRowid: safeNumber(result.lastInsertRowid) };
                  } finally {
                    stmt.setReadBigInts(readBigInts);
                  }
                };
              }
              const value = Reflect.get(stmt, property, stmt);
              return typeof value === "function" ? value.bind(stmt) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
