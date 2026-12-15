// Hermes depends on the instance-transfer redactor alone. Keep this slice verbatim.
const SECRET_NAME = /token|secret|password|passwd|api[-_]?key|apikey|auth|credential|private[-_]?key|access[-_]?key/iu;

export function createRedaction() {
  const names = new Set<string>();
  const url = (owner: string, value: string): string => {
    if (!value) return value;
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return value;
    }
    if (!parsed.username && !parsed.password && !parsed.search && !parsed.hash) return value;
    names.add(owner);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  };
  return {
    args(owner: string, args: readonly string[]): string[] {
      return args.map((arg, index) => {
        const separator = /[=:]/u.exec(arg);
        if (separator && separator.index > 0 && SECRET_NAME.test(arg.slice(0, separator.index))) {
          names.add(owner);
          return arg.slice(0, separator.index + 1);
        }
        const flag = args[index - 1];
        if (!arg.startsWith("-") && flag?.startsWith("-") && !/[=:]/u.test(flag) && SECRET_NAME.test(flag)) {
          names.add(owner);
          return "";
        }
        const equals = arg.indexOf("=");
        if (equals > 0) return arg.slice(0, equals + 1) + url(owner, arg.slice(equals + 1));
        return url(owner, arg);
      });
    },
    url,
    origin(owner: string, value: string): string {
      if (!value) return value;
      let parsed: URL;
      try {
        parsed = new URL(value);
      } catch {
        return value;
      }
      if (`${parsed.origin}/` === parsed.href || parsed.origin === parsed.href) return value;
      names.add(owner);
      return parsed.origin;
    },
    cleared: () => [...names],
  };
}
