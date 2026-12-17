const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const Database = require("better-sqlite3");
const archiver = require("archiver");

function authorized(req) {
  const expected = process.env.BACKUP_TOKEN || "";
  const header = String(req.get("authorization") || "");
  const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!expected || !supplied) return false;
  const a = Buffer.from(supplied, "utf8");
  const b = Buffer.from(expected, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = function registerBackupRoute(app, { db, dataDir, requireBackupPermission }) {
  const exportHandler = async (req, res) => {
    if (req.path !== "/api/admin/backup/export" && !authorized(req)) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    let tempDir;
    let cleaned = false;
    const cleanup = () => {
      if (tempDir && !cleaned) {
        cleaned = true;
        fs.rm(tempDir, { recursive: true, force: true }, () => {});
      }
    };

    try {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "onnightt-backup-"));

      // Use SQLite's online backup API so WAL-mode data is captured consistently.
      const databaseBackup = path.join(tempDir, "onnightt.sqlite");
      await db.backup(databaseBackup);

      const sessionPath = path.join(dataDir, "sessions.sqlite");
      const sessionBackup = path.join(tempDir, "sessions.sqlite");
      let sessionsIncluded = false;
      if (fs.existsSync(sessionPath)) {
        const sessionDb = new Database(sessionPath, { fileMustExist: true, timeout: 10000 });
        try {
          await sessionDb.backup(sessionBackup);
          sessionsIncluded = true;
        } finally {
          sessionDb.close();
        }
      }

      const uploadDir = path.join(dataDir, "uploads");
      const uploadsIncluded = fs.existsSync(uploadDir);
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      res.status(200);
      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", 'attachment; filename="onnightt-backup-' + stamp + '.zip"');
      res.setHeader("Cache-Control", "no-store, max-age=0");

      const archive = archiver("zip", { zlib: { level: 1 } });
      archive.on("warning", (err) => {
        console.warn("Backup archive warning:", err.message);
        if (err.code !== "ENOENT") {
          cleanup();
          if (!res.headersSent) res.status(500);
          res.destroy(err);
        }
      });
      archive.on("error", (err) => {
        console.error("Backup archive error:", err.message);
        cleanup();
        if (!res.headersSent) res.status(500).json({ error: "Unable to create backup." });
        else res.destroy(err);
      });
      archive.on("end", cleanup);
      res.on("close", () => {
        if (!res.writableEnded) archive.abort();
        cleanup();
      });

      archive.pipe(res);
      archive.file(databaseBackup, { name: "database/onnightt.sqlite" });
      if (sessionsIncluded) {
        archive.file(sessionBackup, { name: "database/sessions.sqlite" });
      }
      if (uploadsIncluded) {
        archive.directory(uploadDir, "uploads");
      }
      archive.append(JSON.stringify({
        createdAt: new Date().toISOString(),
        databaseIncluded: true,
        sessionsIncluded,
        uploadsIncluded,
        secretsExcluded: true
      }, null, 2), { name: "manifest.json" });

      await archive.finalize();
    } catch (err) {
      cleanup();
      console.error("Website backup failed:", err);
      if (!res.headersSent) res.status(500).json({ error: "Unable to create backup." });
      else res.destroy(err);
    }
  };
  app.get("/api/backup/export", exportHandler);
  if (requireBackupPermission) app.get("/api/admin/backup/export", requireBackupPermission, exportHandler);
};
