import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DEFAULT_AUDIT_LOG_PATH = "~/.openclaw/wecom-redactor/audit.jsonl";

export function appendJsonlAuditRecord(record, options = {}) {
  const auditLogPath = resolveAuditLogPath(options.auditLogPath);
  fs.mkdirSync(path.dirname(auditLogPath), { recursive: true, mode: 0o700 });
  fs.appendFileSync(auditLogPath, `${JSON.stringify(record)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  return auditLogPath;
}

export function resolveAuditLogPath(auditLogPath = DEFAULT_AUDIT_LOG_PATH) {
  const requestedPath = String(auditLogPath || DEFAULT_AUDIT_LOG_PATH);
  if (requestedPath === "~") {
    return os.homedir();
  }
  if (requestedPath.startsWith("~/")) {
    return path.join(os.homedir(), requestedPath.slice(2));
  }
  if (path.isAbsolute(requestedPath)) {
    return requestedPath;
  }
  return path.resolve(process.cwd(), requestedPath);
}
