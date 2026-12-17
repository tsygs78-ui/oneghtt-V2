const express = require("express");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const app = express();
// Render chạy sau reverse proxy: cần tin cậy proxy để cookie secure hoạt động đúng.
app.set("trust proxy", 1);
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || (process.env.NODE_ENV === "production" ? "" : "onnightt-local-development-secret-change-me");
if (process.env.NODE_ENV === "production" && SESSION_SECRET.length < 32) {
  throw new Error("SESSION_SECRET phải được cấu hình riêng và có ít nhất 32 ký tự trong môi trường production.");
}
if (!SESSION_SECRET) throw new Error("Thiếu SESSION_SECRET. Hãy cấu hình khóa bí mật ổn định trước khi chạy.");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, "onnightt.sqlite"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL,
 email TEXT, password_hash TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'member',
 money_balance INTEGER NOT NULL DEFAULT 0, points_balance INTEGER NOT NULL DEFAULT 0,
 locked INTEGER NOT NULL DEFAULT 0, frozen INTEGER NOT NULL DEFAULT 0,
 bank_cipher TEXT, bank_iv TEXT, bank_tag TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS invites (
 id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE NOT NULL,
 created_by INTEGER, used_by INTEGER, used_at TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS ledger (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, wallet TEXT NOT NULL,
 kind TEXT NOT NULL, amount INTEGER NOT NULL, balance_after INTEGER NOT NULL,
 note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS requests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL,
 amount INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', note TEXT,
 admin_note TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS votes (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, vote_group INTEGER NOT NULL,
 choice TEXT NOT NULL, amount_vnd INTEGER NOT NULL, points_spent INTEGER NOT NULL,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS reports (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, subject TEXT NOT NULL,
 message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', admin_note TEXT,
 created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS posts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, section TEXT NOT NULL, title TEXT NOT NULL,
 body TEXT, media_url TEXT, media_type TEXT DEFAULT 'image', contact_url TEXT,
 active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS notices (
 id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL,
 target_url TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS notice_reads (
 user_id INTEGER NOT NULL, notice_id INTEGER NOT NULL, read_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY(user_id,notice_id),
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE,
 FOREIGN KEY(notice_id) REFERENCES notices(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL DEFAULT '');
`);
// Mở rộng mã giới thiệu theo số lượt sử dụng; tương thích database cũ.
const inviteColumns = db.prepare("PRAGMA table_info(invites)").all().map(x=>x.name);
if (!inviteColumns.includes("max_uses")) db.exec("ALTER TABLE invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1");
if (!inviteColumns.includes("used_count")) db.exec("ALTER TABLE invites ADD COLUMN used_count INTEGER NOT NULL DEFAULT 0");
if (!inviteColumns.includes("expires_at")) db.exec("ALTER TABLE invites ADD COLUMN expires_at TEXT");
db.exec("UPDATE invites SET used_count=1 WHERE used_by IS NOT NULL AND used_count=0");
const requestColumns = db.prepare("PRAGMA table_info(requests)").all().map(x=>x.name);
if (!requestColumns.includes("reserved_points")) db.exec("ALTER TABLE requests ADD COLUMN reserved_points INTEGER NOT NULL DEFAULT 0");
if (!requestColumns.includes("member_notified_at")) db.exec("ALTER TABLE requests ADD COLUMN member_notified_at TEXT");
const noticeColumns = db.prepare("PRAGMA table_info(notices)").all().map(x=>x.name);
if (!noticeColumns.includes("target_url")) db.exec("ALTER TABLE notices ADD COLUMN target_url TEXT NOT NULL DEFAULT ''");
const userColumns = db.prepare("PRAGMA table_info(users)").all().map(x=>x.name);
if (!userColumns.includes("admin_permissions")) db.exec("ALTER TABLE users ADD COLUMN admin_permissions TEXT NOT NULL DEFAULT '[]'");
if (!userColumns.includes("admin_owner")) db.exec("ALTER TABLE users ADD COLUMN admin_owner INTEGER NOT NULL DEFAULT 0");
const ADMIN_PERMISSION_KEYS = ["dashboard","members","withdrawals","votes","content","cities","reports","notices","invites","backup"];
const ADMIN_PERMISSION_LABELS = {dashboard:"Tổng quan",members:"Thành viên & điểm",withdrawals:"Rút tiền",votes:"Quản lý Vote",content:"Hình ảnh & nội dung",cities:"Tỉnh thành",reports:"Báo lỗi",notices:"Thông báo & liên hệ",invites:"Mã giới thiệu",backup:"Sao lưu dữ liệu"};
const reconcileWallets = db.transaction(() => {
  const done = db.prepare("SELECT value FROM app_settings WHERE key='wallet_v2_migration_done'").get();
  if (done?.value === "1") return;
  const rows = db.prepare("SELECT id,points_balance,money_balance FROM users").all();
  const paidByUser = db.prepare("SELECT user_id,COALESCE(SUM(amount),0) AS total FROM requests WHERE kind='withdraw' AND status='paid' GROUP BY user_id").all();
  const paidMap = new Map(paidByUser.map(x=>[Number(x.user_id),Number(x.total||0)]));
  const update = db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?");
  for (const row of rows) {
    const prior = Math.max(Number(row.points_balance || 0), Math.floor(Math.max(0, Number(row.money_balance || 0)) / 1000));
    // Các yêu cầu rút đã thanh toán trước đây chỉ trừ money_balance, không trừ points_balance.
    const legacyPaidPoints = Math.floor((paidMap.get(Number(row.id)) || 0) / 1000);
    const points = Math.max(0, prior - legacyPaidPoints);
    update.run(points, points * 1000, row.id);
    if (legacyPaidPoints > 0) logLedger(row.id, "points", "wallet_migration", -legacyPaidPoints, points, "Đối soát khoản rút đã thanh toán trước khi đồng bộ ví");
  }
  db.prepare("INSERT INTO app_settings(key,value) VALUES('wallet_v2_migration_done','1')").run();
});
reconcileWallets();
const reserveLegacyWithdrawals = db.transaction(() => {
  const pending = db.prepare("SELECT * FROM requests WHERE kind='withdraw' AND status='pending' AND reserved_points=0 ORDER BY id").all();
  for (const request of pending) {
    const amount = Number(request.amount || 0);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount % 1000 !== 0) {
      db.prepare("UPDATE requests SET admin_note=? WHERE id=?").run("Yêu cầu cũ cần Admin rà soát số tiền và số điểm giữ.", request.id);
      continue;
    }
    const points = amount / 1000;
    const user = db.prepare("SELECT points_balance FROM users WHERE id=?").get(request.user_id);
    if (!user || Number(user.points_balance) < points) {
      db.prepare("UPDATE requests SET admin_note=? WHERE id=?").run("Yêu cầu cũ chưa thể tự giữ điểm do số dư khả dụng không đủ; Admin cần rà soát.", request.id);
      continue;
    }
    const balance = Number(user.points_balance) - points;
    db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(balance, balance * 1000, request.user_id);
    db.prepare("UPDATE requests SET reserved_points=? WHERE id=?").run(points, request.id);
    logLedger(request.user_id, "points", "withdraw_hold", -points, balance, "Giữ điểm cho yêu cầu rút cũ #" + request.id);
  }
});
reserveLegacyWithdrawals();

const keyHex = process.env.BANK_ENCRYPTION_KEY || "";
function bankKey() {
  if (!/^[0-9a-fA-F]{64}$/.test(keyHex)) throw new Error("BANK_ENCRYPTION_KEY chưa được cấu hình đúng (64 ký tự hex).");
  return Buffer.from(keyHex, "hex");
}
function encryptBank(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", bankKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return { cipher: encrypted.toString("hex"), iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex") };
}
function decryptBank(row) {
  if (!row.bank_cipher) return "";
  const decipher = crypto.createDecipheriv("aes-256-gcm", bankKey(), Buffer.from(row.bank_iv, "hex"));
  decipher.setAuthTag(Buffer.from(row.bank_tag, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(row.bank_cipher, "hex")), decipher.final()]).toString("utf8");
}
function adminPermissions(u) {
  if (!u || u.role !== "admin") return [];
  if (Number(u.admin_owner) === 1) return [...ADMIN_PERMISSION_KEYS];
  try { const value=JSON.parse(u.admin_permissions||"[]"); return Array.isArray(value) ? value.filter(x=>ADMIN_PERMISSION_KEYS.includes(x)) : []; } catch { return []; }
}
function hasAdminPermission(u,key) { return Number(u?.admin_owner)===1 || adminPermissions(u).includes(key); }
function safeUser(u) {
  return u && { id:u.id, username:u.username, email:u.email, role:u.role, money_balance:u.money_balance,
    points_balance:u.points_balance, locked:!!u.locked, frozen:!!u.frozen, has_bank:!!u.bank_cipher,
    adminOwner:Number(u.admin_owner)===1, adminPermissions:adminPermissions(u) };
}
function currentUser(req) { return req.session.userId ? db.prepare("SELECT * FROM users WHERE id=?").get(req.session.userId) : null; }
function requireAuth(req,res,next) {
  const u=currentUser(req); if(!u) return res.status(401).json({error:"Vui lòng đăng nhập."});
  if(u.locked || u.frozen) return res.status(403).json({error:"Tài khoản đang bị khóa hoặc đóng băng."});
  req.user=u; next();
}
function permissionForAdminRequest(req) {
  const p=req.path, m=req.method;
  if (p==="/api/admin/overview") return "dashboard";
  if (p==="/api/admin/vote-config") return "votes";
  if (p==="/api/admin/city-settings") return "cities";
  if (p==="/api/admin/contact-settings") return "notices";
  if (/^\/api\/admin\/invite(?:\/\d+)?$/.test(p)) return "invites";
  if (/^\/api\/admin\/user\/\d+\/(?:password|profile|status|balance|bank)$/.test(p)) return "members";
  if (/^\/api\/admin\/request\/\d+$/.test(p)) return "withdrawals";
  if (/^\/api\/admin\/report\/\d+$/.test(p)) return "reports";
  if (p==="/api/admin/post" || /^\/api\/admin\/post\/\d+\/(?:update|delete)$/.test(p) || p==="/api/admin/upload") return "content";
  if (p==="/api/admin/notice" || /^\/api\/admin\/notice\/\d+\/delete$/.test(p)) return "notices";
  if (p==="/api/admin/backup/status" || p==="/api/admin/backup/export") return "backup";
  return null;
}
function requirePermission(permission) {
  return (req,res,next)=>{
    const u=currentUser(req);
    if(!u || u.role!=="admin") return res.status(403).json({error:"Chỉ Admin được phép."});
    if(u.locked || u.frozen) return res.status(403).json({error:"Tài khoản Admin đang bị khóa hoặc đóng băng."});
    if(!hasAdminPermission(u,permission)) return res.status(403).json({error:"Tài khoản Admin chưa được cấp quyền: "+(ADMIN_PERMISSION_LABELS[permission]||permission)+"."});
    req.user=u; next();
  };
}
function requireAdmin(req,res,next) {
  const permission=permissionForAdminRequest(req);
  if(!permission) return res.status(403).json({error:"API quản trị chưa được phân quyền."});
  return requirePermission(permission)(req,res,next);
}
function requireAdminOwner(req,res,next) {
  const u=currentUser(req);
  if(!u || u.role!=="admin" || Number(u.admin_owner)!==1) return res.status(403).json({error:"Chỉ Admin chủ sở hữu mới được quản lý quyền Admin."});
  if(u.locked || u.frozen) return res.status(403).json({error:"Tài khoản Admin đang bị khóa hoặc đóng băng."});
  req.user=u; next();
}
function logLedger(userId,wallet,kind,amount,balance,note) {
  db.prepare("INSERT INTO ledger(user_id,wallet,kind,amount,balance_after,note) VALUES(?,?,?,?,?,?)")
    .run(userId,wallet,kind,amount,balance,note||"");
}
function moneyLabel(v) { return Number(v||0).toLocaleString("vi-VN")+" VNĐ"; }
function asAmount(v) {
  const n=Number(v); if(!Number.isSafeInteger(n) || n<=0 || n>1000000000) throw new Error("Số tiền/điểm không hợp lệ.");
  return n;
}

app.use(helmet({contentSecurityPolicy:false}));
app.use(express.json({limit:"1mb"}));
app.use(express.urlencoded({extended:false}));
app.use(session({
  store:new SQLiteStore({db:"sessions.sqlite",dir:DATA_DIR}),
  secret:SESSION_SECRET,
  resave:false, saveUninitialized:false, rolling:true,
  cookie:{httpOnly:true,sameSite:"lax",secure:process.env.NODE_ENV==="production",maxAge:30*24*60*60*1000}
}));
app.use("/api", rateLimit({windowMs:15*60*1000, limit:300, standardHeaders:true, legacyHeaders:false}));
const requireBackupPermission=requirePermission("backup");
require("./backup")(app, { db, dataDir: DATA_DIR, requireBackupPermission });
// Bảo vệ trực tiếp từng trang Admin theo quyền đã cấp ở máy chủ.
app.use((req,res,next)=>{
  if(/^\/admin(?:-[a-z0-9-]+)?\.html$/i.test(req.path)){
    const u=currentUser(req);
    if(!u) return res.redirect(302,"/login.html");
    if(u.role!=="admin" || u.locked || u.frozen) return res.redirect(302,"/home.html");
    const page=req.path.slice(1,-5);
    const pagePermission={"admin":"dashboard","admin-members":"members","admin-withdrawals":"withdrawals","admin-votes":"votes","admin-content":"content","admin-cinema":"content","admin-cities":"cities","admin-reports":"reports","admin-notices":"notices","admin-invites":"invites","admin-deposits":"members","admin-backup":"backup"}[page];
    if(page==="admin-permissions" && Number(u.admin_owner)!==1) return res.redirect(302,"/admin.html");
    if(pagePermission && !hasAdminPermission(u,pagePermission)) return res.redirect(302,"/admin.html");
  }
  next();
});
app.use(express.static(path.join(__dirname,"public")));
const uploadDir=path.join(DATA_DIR,"uploads"); fs.mkdirSync(uploadDir,{recursive:true});
app.use("/uploads",express.static(uploadDir));
const upload=multer({storage:multer.diskStorage({destination:uploadDir,filename:(req,file,cb)=>cb(null,Date.now()+"-"+crypto.randomBytes(5).toString("hex")+path.extname(file.originalname).toLowerCase())}),limits:{fileSize:10*1024*1024},fileFilter:(req,file,cb)=>cb(null,/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm))$/.test(file.mimetype))});

if(process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
  const configuredAdmin=db.prepare("SELECT id,role FROM users WHERE username=? COLLATE NOCASE LIMIT 1").get(process.env.ADMIN_USERNAME);
  if(configuredAdmin) {
    db.prepare("UPDATE users SET admin_owner=0 WHERE admin_owner=1").run();
    db.prepare("UPDATE users SET role='admin',admin_owner=1,admin_permissions='[\"*\"]' WHERE id=?").run(configuredAdmin.id);
  } else {
    const exists=db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get();
    if(!exists) {
      const hash=bcrypt.hashSync(process.env.ADMIN_PASSWORD,12);
      db.prepare("INSERT INTO users(username,email,password_hash,role,admin_owner,admin_permissions) VALUES(?,?,?,'admin',1,'[\"*\"]')")
        .run(process.env.ADMIN_USERNAME,process.env.ADMIN_EMAIL||"",hash);
      console.log("Đã tạo tài khoản Admin chủ sở hữu ban đầu.");
    } else {
      console.warn("ADMIN_USERNAME chưa tồn tại; không tự tạo hoặc cấp quyền cho tài khoản khác.");
    }
  }
}
// Tài khoản Admin phụ luôn có đầy đủ quyền vận hành như Admin chính.
// Chỉ Admin chủ sở hữu được quản lý/phân quyền tài khoản Admin và truy cập nhật ký quản trị.
const ownerExists=db.prepare("SELECT id FROM users WHERE role='admin' AND admin_owner=1 LIMIT 1").get();
if(!ownerExists){const firstAdmin=db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1").get();if(firstAdmin)db.prepare("UPDATE users SET admin_owner=1,admin_permissions='[\"*\"]' WHERE id=?").run(firstAdmin.id);}
const fullAdminPermissions=JSON.stringify(ADMIN_PERMISSION_KEYS);
db.prepare("UPDATE users SET admin_permissions=? WHERE role='admin' AND admin_owner=0").run(fullAdminPermissions);

app.get("/api/me",(req,res)=>res.json({user:safeUser(currentUser(req))}));
app.post("/api/register",(req,res)=>{
  try {
    const username=String(req.body.username||"").trim();
    const email=String(req.body.email||"").trim();
    const password=String(req.body.password||"");
    const code=String(req.body.inviteCode||"").trim().toUpperCase();
    if(!/^[a-zA-Z0-9_]{3,24}$/.test(username)) throw new Error("Tên đăng nhập 3–24 ký tự, chỉ gồm chữ, số và _.");
    if(!/^[A-Z0-9_-]{3,24}$/.test(code)) throw new Error("Mã giới thiệu phải dài 3–24 ký tự, chỉ gồm chữ, số, _ hoặc -.");
    if(password.length<5) throw new Error("Mật khẩu phải có ít nhất 5 ký tự (chữ hoặc số đều được).");
    const createMember=db.transaction(()=>{
      const invite=db.prepare("SELECT * FROM invites WHERE code=? AND (expires_at IS NULL OR expires_at>CURRENT_TIMESTAMP)").get(code);
      if(!invite || Number(invite.used_count||0)>=Number(invite.max_uses||1)) throw new Error("Mã giới thiệu không hợp lệ, đã hết hạn hoặc hết lượt sử dụng.");
      const info=db.prepare("INSERT INTO users(username,email,password_hash) VALUES(?,?,?)")
        .run(username,email,bcrypt.hashSync(password,12));
      const used=db.prepare("UPDATE invites SET used_by=COALESCE(used_by,?),used_at=COALESCE(used_at,CURRENT_TIMESTAMP),used_count=used_count+1 WHERE id=? AND used_count<max_uses AND (expires_at IS NULL OR expires_at>CURRENT_TIMESTAMP)")
        .run(info.lastInsertRowid,invite.id);
      if(used.changes!==1) throw new Error("Mã giới thiệu vừa hết hạn hoặc hết lượt sử dụng. Vui lòng thử mã khác.");
      return info;
    });
    const info=createMember();
    req.session.userId=info.lastInsertRowid;
    req.session.save(err=>{
      if(err) return res.status(500).json({error:"Không lưu được phiên đăng nhập. Vui lòng thử lại."});
      res.json({ok:true,user:safeUser(currentUser(req))});
    });
  } catch(e) { res.status(400).json({error:e.message.includes("UNIQUE")?"Tên đăng nhập đã tồn tại.":e.message}); }
});
app.post("/api/login",(req,res)=>{
  const password=String(req.body.password||"");
  if(password.length<5) return res.status(400).json({error:"Mật khẩu phải có ít nhất 5 ký tự."});
  const u=db.prepare("SELECT * FROM users WHERE username=?").get(String(req.body.username||"").trim());
  if(!u || !bcrypt.compareSync(password,u.password_hash)) return res.status(401).json({error:"Sai tên đăng nhập hoặc mật khẩu."});
  if(u.locked || u.frozen) return res.status(403).json({error:"Tài khoản đang bị khóa hoặc đóng băng."});
  req.session.userId=u.id;
  req.session.save(err=>{
    if(err) return res.status(500).json({error:"Không lưu được phiên đăng nhập. Vui lòng thử lại."});
    res.json({ok:true,user:safeUser(u)});
  });
});
app.post("/api/change-password",requireAuth,(req,res)=>{
  try {
    const current=String(req.body.currentPassword||"");
    const next=String(req.body.newPassword||"");
    const confirm=String(req.body.confirmPassword||"");
    if(!bcrypt.compareSync(current,req.user.password_hash)) throw new Error("Mật khẩu hiện tại không chính xác.");
    if(next.length<5) throw new Error("Mật khẩu mới phải có ít nhất 5 ký tự.");
    if(next.length>128) throw new Error("Mật khẩu mới quá dài.");
    if(next!==confirm) throw new Error("Mật khẩu xác nhận không khớp.");
    if(next===current) throw new Error("Mật khẩu mới phải khác mật khẩu hiện tại.");
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(bcrypt.hashSync(next,12),req.user.id);
    res.json({ok:true});
  } catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/admin/user/:id/password",requireAdmin,(req,res)=>{
  try {
    const id=Number(req.params.id), next=String(req.body.newPassword||""), confirm=String(req.body.confirmPassword||"");
    if(!Number.isSafeInteger(id)||id<1) throw new Error("Thành viên không hợp lệ.");
    if(next.length<5) throw new Error("Mật khẩu mới phải có ít nhất 5 ký tự.");
    if(next.length>128) throw new Error("Mật khẩu mới quá dài.");
    if(next!==confirm) throw new Error("Mật khẩu xác nhận không khớp.");
    const target=db.prepare("SELECT id,role FROM users WHERE id=?").get(id);
    if(!target || target.role!=="member") throw new Error("Chỉ có thể đổi mật khẩu cho tài khoản thành viên.");
    db.prepare("UPDATE users SET password_hash=? WHERE id=?").run(bcrypt.hashSync(next,12),id);
    res.json({ok:true});
  } catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/logout",(req,res)=>req.session.destroy(()=>res.json({ok:true})));

app.get("/api/content",(req,res)=>{
  res.json({
    posts:db.prepare("SELECT * FROM posts WHERE active=1 ORDER BY id DESC").all(),
    supportContactUrl:process.env.SUPPORT_CONTACT_URL || "",
    cityConfig:(()=>{const get=k=>db.prepare("SELECT value FROM app_settings WHERE key=?").get(k)?.value||"";let featured=[];try{featured=JSON.parse(get("city_featured_members")||"[]")}catch{};const members=featured.map(x=>{const u=db.prepare("SELECT id,username FROM users WHERE id=? AND locked=0 AND frozen=0").get(Number(x.userId));return u?{id:u.id,username:u.username,displayName:String(x.displayName||u.username),avatarUrl:String(x.avatarUrl||"")}:null}).filter(Boolean);return {gatherUrl:get("city_gather_url"),supportUrl:get("city_support_url")||process.env.SUPPORT_CONTACT_URL||"",featuredMembers:members};})(),
    notices:db.prepare("SELECT n.*,CASE WHEN nr.notice_id IS NULL THEN 0 ELSE 1 END AS is_read FROM notices n LEFT JOIN notice_reads nr ON nr.notice_id=n.id AND nr.user_id=? WHERE n.active=1 ORDER BY n.id DESC").all(currentUser(req)?.id||-1)
  });
});
app.get("/api/notice/:id",requireAuth,(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1) return res.status(400).json({error:"Thông báo không hợp lệ."});
  const notice=db.prepare("SELECT * FROM notices WHERE id=? AND active=1").get(id);
  if(!notice) return res.status(404).json({error:"Không tìm thấy thông báo."});
  db.prepare("INSERT OR IGNORE INTO notice_reads(user_id,notice_id) VALUES(?,?)").run(req.user.id,id);
  res.json({notice});
});
app.get("/api/history",requireAuth,(req,res)=>{
  // Member-facing history is withdrawal-only; accounting records remain stored.
  res.json({requests:db.prepare("SELECT * FROM requests WHERE user_id=? AND kind='withdraw' ORDER BY id DESC LIMIT 100").all(req.user.id)});
});
app.get("/api/withdrawal-notifications",requireAuth,(req,res)=>{
  const notifications=db.prepare("SELECT id,amount,status,admin_note,note,created_at,updated_at FROM requests WHERE user_id=? AND kind='withdraw' AND status IN ('paid','rejected') AND member_notified_at IS NULL ORDER BY updated_at,id LIMIT 20").all(req.user.id);
  res.json({notifications});
});
app.post("/api/withdrawal-notifications/:id/read",requireAuth,(req,res)=>{
  const id=Number(req.params.id);
  if(!Number.isSafeInteger(id)||id<1) return res.status(400).json({error:"Thông báo không hợp lệ."});
  const result=db.prepare("UPDATE requests SET member_notified_at=CURRENT_TIMESTAMP WHERE id=? AND user_id=? AND kind='withdraw' AND status IN ('paid','rejected') AND member_notified_at IS NULL").run(id,req.user.id);
  if(!result.changes) return res.status(404).json({error:"Thông báo không tồn tại hoặc đã được xác nhận."});
  res.json({ok:true});
});
app.get("/api/bank",requireAuth,(req,res)=>{
  try {
    if(!req.user.bank_cipher) return res.json({linked:false});
    const [bankName,accountName,accountNumber]=decryptBank(req.user).split(" | ");
    res.json({linked:true,bankName,accountName,accountNumber});
  } catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/bank",requireAuth,(req,res)=>{
  try {
    if(req.user.bank_cipher) throw new Error("Thông tin ngân hàng đã liên kết và không thể tự sửa. Vui lòng liên hệ Admin.");
    const value=[req.body.bankName,req.body.accountName,req.body.accountNumber].map(x=>String(x||"").trim()).join(" | ");
    if(value.split(" | ").some(x=>!x)) throw new Error("Vui lòng nhập đủ ngân hàng, chủ tài khoản và số tài khoản.");
    const enc=encryptBank(value);
    db.prepare("UPDATE users SET bank_cipher=?,bank_iv=?,bank_tag=? WHERE id=?").run(enc.cipher,enc.iv,enc.tag,req.user.id);
    res.json({ok:true});
  } catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/request",requireAuth,(req,res)=>{
  try {
    const kind=String(req.body.kind||"");
    if(kind!=="withdraw") throw new Error("Hiện chỉ hỗ trợ yêu cầu rút tiền.");
    // Tỷ giá thống nhất: 1 điểm = 1.000 VNĐ.
    const points=asAmount(req.body.points!==undefined?req.body.points:req.body.amount);
    if(points<1000) throw new Error("Số điểm rút tối thiểu là 1.000 điểm (1.000.000 VNĐ).");
    const amount=points*1000;
    if(!Number.isSafeInteger(amount)) throw new Error("Số điểm rút vượt giới hạn cho phép.");
    const tx=db.transaction(()=>{
      const user=db.prepare("SELECT * FROM users WHERE id=?").get(req.user.id);
      if(!user || !user.bank_cipher) throw new Error("Bạn cần liên kết ngân hàng trước khi yêu cầu rút.");
      if(Number(user.points_balance)<points) throw new Error("Số điểm khả dụng không đủ.");
      const balance=Number(user.points_balance)-points;
      db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(balance,balance*1000,user.id);
      const result=db.prepare("INSERT INTO requests(user_id,kind,amount,note,reserved_points) VALUES(?,?,?,?,?)")
        .run(user.id,kind,amount,String(req.body.note||"").slice(0,300),points);
      logLedger(user.id,"points","withdraw_hold",-points,balance,"Giữ điểm cho yêu cầu rút #" + result.lastInsertRowid);
      return result.lastInsertRowid;
    });
    const id=tx.immediate();
    res.json({ok:true,id,points,amount});
  }catch(e){res.status(400).json({error:e.message});}
});
function readVoteConfig(){
  const get=k=>db.prepare("SELECT value FROM app_settings WHERE key=?").get(k)?.value;
  let saved={};try{saved=JSON.parse(get("vote_config")||"{}")}catch{}
  const choices={Sexy:"❤️",Lady:"💎",Great:"⭐",Cool:"❄️"};
  return {groups:[1,2,3].map(group=>({group,open:saved.groups?.[group]?.open!==false,title:String(saved.groups?.[group]?.title||`Vote nhóm ${group}`).slice(0,60)})),choices:Object.fromEntries(Object.keys(choices).map(k=>[k,{icon:choices[k],imageUrl:String(saved.choices?.[k]?.imageUrl||"")}]))};
}
app.get("/api/vote/stats",requireAuth,(req,res)=>{
  const config=readVoteConfig();
  const groups=[1,2,3].map(group=>{
    const rows=db.prepare("SELECT choice,COUNT(*) AS ballots,SUM(points_spent) AS points FROM votes WHERE vote_group=? GROUP BY choice").all(group);
    const total=rows.reduce((n,x)=>n+Number(x.points||0),0);
    const totalVotes=rows.reduce((n,x)=>n+Number(x.ballots||0),0);
    const meta=config.groups.find(x=>x.group===group);
    return {...meta,total,totalVotes,choices:["Sexy","Lady","Great","Cool"].map(choice=>{const x=rows.find(r=>r.choice===choice);const points=Number(x?.points||0);return {choice,points,ballots:Number(x?.ballots||0),percent:total?Math.round(points*1000/total)/10:0}})};
  });
  res.json({groups,choices:config.choices});
});
app.post("/api/admin/vote-config",requireAdmin,(req,res)=>{
  const groups={};
  for(const n of [1,2,3]){const x=req.body.groups?.[n]||{};groups[n]={open:x.open===true,title:String(x.title||`Vote nhóm ${n}`).trim().slice(0,60)||`Vote nhóm ${n}`};}
  const validUrl=v=>{const x=String(v||'').trim();if(!x)return '';try{const u=new URL(x);return ['https:','http:'].includes(u.protocol)?x:''}catch{return ''}};
  const choices={};for(const name of ['Sexy','Lady','Great','Cool']){const raw=req.body.choices?.[name]?.imageUrl||'';const url=validUrl(raw);if(raw&&!url)return res.status(400).json({error:`Ảnh ${name} phải là liên kết http/https hợp lệ.`});choices[name]={imageUrl:url};}
  db.prepare("INSERT INTO app_settings(key,value) VALUES('vote_config',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({groups,choices}));
  res.json({ok:true,config:readVoteConfig()});
});
app.post("/api/vote",requireAuth,(req,res)=>{
  try {
    const group=Number(req.body.group), choice=String(req.body.choice||"");
    const amount=asAmount(req.body.amountVnd);
    if(![1,2,3].includes(group)) throw new Error("Nhóm Vote không hợp lệ.");
    if(readVoteConfig().groups.find(x=>x.group===group)?.open!==true) throw new Error("Nhóm Vote này hiện đang đóng.");
    if(!["Sexy","Lady","Great","Cool"].includes(choice)) throw new Error("Lựa chọn không hợp lệ.");
    const points=amount; // 1.000 VND = 1.000 điểm
    const tx=db.transaction(()=>{
      const u=db.prepare("SELECT * FROM users WHERE id=?").get(req.user.id);
      if(u.points_balance<points) throw new Error("Không đủ điểm khả dụng.");
      const balance=u.points_balance-points;
      db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(balance,balance*1000,u.id);
      db.prepare("INSERT INTO votes(user_id,vote_group,choice,amount_vnd,points_spent) VALUES(?,?,?,?,?)").run(u.id,group,choice,amount,points);
      logLedger(u.id,"points","vote",-points,balance,`Vote nhóm ${group} - ${choice}`);
    });
    tx(); res.json({ok:true,user:safeUser(currentUser(req))});
  }catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/report",requireAuth,(req,res)=>{
  const subject=String(req.body.subject||"").trim(), message=String(req.body.message||"").trim();
  if(!subject||!message) return res.status(400).json({error:"Vui lòng nhập tiêu đề và mô tả sự cố."});
  db.prepare("INSERT INTO reports(user_id,subject,message) VALUES(?,?,?)").run(req.user.id,subject,message.slice(0,3000));
  res.json({ok:true});
});

app.get("/api/admin/admins",requireAdminOwner,(req,res)=>{
  const users=db.prepare("SELECT id,username,email,role,locked,frozen,admin_permissions,admin_owner FROM users WHERE role IN ('admin','member') ORDER BY role DESC,username COLLATE NOCASE").all().map(u=>({...u,permissions:adminPermissions(u),owner:Number(u.admin_owner)===1}));
  res.json({users,permissionLabels:ADMIN_PERMISSION_LABELS,permissionKeys:ADMIN_PERMISSION_KEYS});
});
app.post("/api/admin/admins",requireAdminOwner,(req,res)=>{
  try {
    const id=Number(req.body.userId), target=db.prepare("SELECT id,role,admin_owner FROM users WHERE id=?").get(id);
    if(!Number.isSafeInteger(id)||id<1||!target) throw new Error("Không tìm thấy tài khoản.");
    if(Number(target.admin_owner)===1) throw new Error("Không thể thay đổi quyền chủ sở hữu.");
    // Admin phụ được cấp toàn bộ quyền vận hành; quyền chủ sở hữu vẫn tách biệt.
    db.prepare("UPDATE users SET role='admin',admin_owner=0,admin_permissions=? WHERE id=?").run(JSON.stringify(ADMIN_PERMISSION_KEYS),id);
    res.json({ok:true});
  } catch(e){res.status(400).json({error:e.message});}
});
app.patch("/api/admin/admins/:id",requireAdminOwner,(req,res)=>{
  try {
    const id=Number(req.params.id),target=db.prepare("SELECT id,role,admin_owner FROM users WHERE id=?").get(id);
    if(!target||target.role!=="admin") throw new Error("Tài khoản Admin không tồn tại.");
    if(Number(target.admin_owner)===1) throw new Error("Không thể thay đổi quyền chủ sở hữu.");
    // Không cho cấu hình hạn chế quyền vận hành của Admin phụ.
    db.prepare("UPDATE users SET admin_permissions=? WHERE id=?").run(JSON.stringify(ADMIN_PERMISSION_KEYS),id);
    res.json({ok:true});
  } catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/admin/admins/:id/revoke",requireAdminOwner,(req,res)=>{
  try {
    const id=Number(req.params.id),target=db.prepare("SELECT id,role,admin_owner FROM users WHERE id=?").get(id);
    if(!target||target.role!=="admin") throw new Error("Tài khoản Admin không tồn tại.");
    if(Number(target.admin_owner)===1) throw new Error("Không thể thu hồi quyền chủ sở hữu.");
    db.prepare("UPDATE users SET role='member',admin_owner=0,admin_permissions='[]' WHERE id=?").run(id);
    res.json({ok:true});
  } catch(e){res.status(400).json({error:e.message});}
});
app.get("/api/admin/overview",requireAdmin,(req,res)=>{
  const can=key=>hasAdminPermission(req.user,key);
  const stats={totalMembers:db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='member'").get().n,locked:db.prepare("SELECT COUNT(*) AS n FROM users WHERE role='member' AND (locked=1 OR frozen=1)").get().n,pendingWithdrawals:db.prepare("SELECT COUNT(*) AS n FROM requests WHERE kind='withdraw' AND status='pending'").get().n,totalPointsCredited:db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM ledger WHERE wallet='points' AND kind='admin_adjust'").get().total};
  const users=can("members")?db.prepare("SELECT u.id,u.username,u.email,u.role,u.money_balance,u.points_balance,u.locked,u.frozen,u.created_at,COALESCE((SELECT SUM(l.amount) FROM ledger l WHERE l.user_id=u.id AND l.wallet='points' AND l.kind='admin_adjust'),0) AS total_points_credited,COALESCE((SELECT SUM(v.points_spent) FROM votes v WHERE v.user_id=u.id),0) AS total_points_spent FROM users u ORDER BY u.id DESC").all():can("cities")?db.prepare("SELECT id,username,email,role,locked,frozen FROM users WHERE role='member' ORDER BY id DESC").all():[];
  const get=k=>db.prepare("SELECT value FROM app_settings WHERE key=?").get(k)?.value||"";
  let featured=[];try{featured=JSON.parse(get("city_featured_members")||"[]")}catch{}
  res.json({stats,users,requests:can("withdrawals")?db.prepare("SELECT r.*,u.username FROM requests r JOIN users u ON u.id=r.user_id WHERE r.kind='withdraw' ORDER BY r.id DESC LIMIT 200").all():[],reports:can("reports")?db.prepare("SELECT r.*,u.username FROM reports r LEFT JOIN users u ON u.id=r.user_id ORDER BY r.id DESC LIMIT 200").all():[],invites:can("invites")?db.prepare("SELECT * FROM invites ORDER BY id DESC LIMIT 100").all():[],votes:can("votes")?db.prepare("SELECT v.*,u.username FROM votes v JOIN users u ON u.id=v.user_id ORDER BY v.id DESC LIMIT 300").all():[],voteConfig:can("votes")?readVoteConfig():null,posts:can("content")?db.prepare("SELECT * FROM posts ORDER BY id DESC LIMIT 100").all():[],notices:can("notices")?db.prepare("SELECT * FROM notices ORDER BY id DESC LIMIT 100").all():[],cityConfig:(can("cities")||can("notices"))?{gatherUrl:get("city_gather_url"),supportUrl:get("city_support_url")||process.env.SUPPORT_CONTACT_URL||"",featuredMembers:featured}:null});
});
app.get("/api/admin/backup/status",requireAdmin,(req,res)=>{
  const uploadDir=path.join(DATA_DIR,"uploads");let uploadCount=0,uploadBytes=0;
  const walk=dir=>{if(!fs.existsSync(dir))return;for(const item of fs.readdirSync(dir,{withFileTypes:true})){const full=path.join(dir,item.name);if(item.isDirectory())walk(full);else{uploadCount++;try{uploadBytes+=fs.statSync(full).size}catch{}}}};walk(uploadDir);
  const dbPath=path.join(DATA_DIR,"onnightt.sqlite"),sessionPath=path.join(DATA_DIR,"sessions.sqlite");
  res.json({tokenConfigured:!!process.env.BACKUP_TOKEN,databaseBytes:fs.existsSync(dbPath)?fs.statSync(dbPath).size:0,sessionDatabaseExists:fs.existsSync(sessionPath),uploadCount,uploadBytes,folderId:"16uec8-AKByFpRbUe6HRYOwapus60lgOr"});
});
app.post("/api/admin/city-settings",requireAdmin,(req,res)=>{
  const validUrl=v=>{const x=String(v||"").trim();if(!x)return "";try{const u=new URL(x);return ["http:","https:"].includes(u.protocol)?x:""}catch{return ""}};
  const gatherUrl=validUrl(req.body.gatherUrl),supportUrl=validUrl(req.body.supportUrl);
  if((req.body.gatherUrl&&!gatherUrl)||(req.body.supportUrl&&!supportUrl))return res.status(400).json({error:"Liên kết phải bắt đầu bằng http:// hoặc https://"});
  const featured=Array.isArray(req.body.featuredMembers)?req.body.featuredMembers.slice(0,12).map(x=>({userId:Number(x.userId),displayName:String(x.displayName||"").trim().slice(0,60),avatarUrl:validUrl(x.avatarUrl)})).filter(x=>Number.isInteger(x.userId)&&x.userId>0):[];
  for(const x of featured){if(!db.prepare("SELECT id FROM users WHERE id=?").get(x.userId))return res.status(400).json({error:"Có thành viên được chọn không tồn tại."});if(x.avatarUrl===undefined)return res.status(400).json({error:"Liên kết ảnh đại diện không hợp lệ."});}
  const save=db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value");
  save.run("city_gather_url",gatherUrl);if(Object.prototype.hasOwnProperty.call(req.body,"supportUrl"))save.run("city_support_url",supportUrl);save.run("city_featured_members",JSON.stringify(featured));res.json({ok:true});
});
app.post("/api/admin/contact-settings",requireAdmin,(req,res)=>{
  const raw=String(req.body.supportUrl||"").trim();
  let supportUrl="";
  if(raw){try{const u=new URL(raw);if(!["http:","https:"].includes(u.protocol))throw new Error();supportUrl=raw;}catch{return res.status(400).json({error:"Liên kết phải bắt đầu bằng http:// hoặc https://"});}}
  db.prepare("INSERT INTO app_settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run("city_support_url",supportUrl);
  res.json({ok:true});
});
app.post("/api/admin/invite",requireAdmin,(req,res)=>{
  const requested=String(req.body.code||"").trim().toUpperCase();
  const code=requested || crypto.randomBytes(5).toString("hex").toUpperCase();
  const maxUses=Number(req.body.maxUses??1);
  const rawExpiry=String(req.body.expiresAt||"").trim();
  const validDate=/^\d{4}-\d{2}-\d{2}$/.test(rawExpiry)&&(()=>{const date=new Date(rawExpiry+"T00:00:00Z");return !Number.isNaN(date.getTime())&&date.toISOString().slice(0,10)===rawExpiry})();
  const expiresAt=rawExpiry&&validDate?rawExpiry+" 23:59:59":null;
  if(!/^[A-Z0-9_-]{3,24}$/.test(code)) return res.status(400).json({error:"Mã giới thiệu phải dài 3–24 ký tự, chỉ gồm chữ không dấu, số, _ hoặc -."});
  if(!Number.isSafeInteger(maxUses)||maxUses<1||maxUses>1000000) return res.status(400).json({error:"Số lượt sử dụng phải từ 1 đến 1.000.000."});
  if(rawExpiry&&!expiresAt) return res.status(400).json({error:"Ngày hết hạn không hợp lệ."});
  if(expiresAt&&expiresAt<=new Date().toISOString().slice(0,10)+" 00:00:00") return res.status(400).json({error:"Ngày hết hạn phải từ hôm nay trở đi."});
  try {
    db.prepare("INSERT INTO invites(code,created_by,max_uses,used_count,expires_at) VALUES(?,?,?,0,?)").run(code,req.user.id,maxUses,expiresAt);
    res.json({ok:true,code,maxUses,expiresAt});
  } catch(e) { res.status(400).json({error:e.message.includes("UNIQUE")?"Mã giới thiệu này đã tồn tại. Hãy chọn mã khác.":"Không tạo được mã giới thiệu."}); }
});
app.patch("/api/admin/invite/:id",requireAdmin,(req,res)=>{
  const id=Number(req.params.id), maxUses=Number(req.body.maxUses);
  if(!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(maxUses)||maxUses<1||maxUses>1000000) return res.status(400).json({error:"Số lượt sử dụng phải từ 1 đến 1.000.000."});
  const invite=db.prepare("SELECT * FROM invites WHERE id=?").get(id);
  if(!invite) return res.status(404).json({error:"Không tìm thấy mã giới thiệu."});
  if(maxUses<Number(invite.used_count||0)) return res.status(400).json({error:`Mã này đã dùng ${invite.used_count} lượt, không thể đặt giới hạn thấp hơn.`});
  db.prepare("UPDATE invites SET max_uses=? WHERE id=?").run(maxUses,id);
  res.json({ok:true,maxUses});
});
app.post("/api/admin/user/:id/profile",requireAdmin,(req,res)=>{
  const target=db.prepare("SELECT role FROM users WHERE id=?").get(Number(req.params.id));
  if(!target || target.role!=="member") return res.status(403).json({error:"Không được chỉnh sửa tài khoản Admin bằng chức năng quản lý thành viên."});
  const username=String(req.body.username||"").trim(), email=String(req.body.email||"").trim();
  if(!/^[a-zA-Z0-9_]{3,24}$/.test(username)) return res.status(400).json({error:"Tên tài khoản 3–24 ký tự, chỉ gồm chữ, số và _."});
  try { db.prepare("UPDATE users SET username=?,email=? WHERE id=?").run(username,email,Number(req.params.id)); res.json({ok:true}); }
  catch(e){res.status(400).json({error:e.message.includes("UNIQUE")?"Tên tài khoản đã tồn tại.":e.message});}
});
app.post("/api/admin/user/:id/status",requireAdmin,(req,res)=>{
  const id=Number(req.params.id), locked=req.body.locked?1:0, frozen=req.body.frozen?1:0;
  const target=db.prepare("SELECT role FROM users WHERE id=?").get(id);
  if(!target || target.role!=="member") return res.status(403).json({error:"Không được khóa hoặc đóng băng tài khoản Admin bằng chức năng thành viên."});
  db.prepare("UPDATE users SET locked=?,frozen=? WHERE id=?").run(locked,frozen,id); res.json({ok:true});
});
app.post("/api/admin/user/:id/balance",requireAdmin,(req,res)=>{
  try {
    const id=Number(req.params.id), wallet=String(req.body.wallet||"points"), delta=Number(req.body.delta), note=String(req.body.note||"Admin điều chỉnh");
    if(!["money","points"].includes(wallet)||!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>1000000000) throw new Error("Thông tin điều chỉnh không hợp lệ.");
    if(wallet==="money"&&delta%1000!==0) throw new Error("Điều chỉnh theo VNĐ phải chia hết cho 1.000.");
    const deltaPoints=wallet==="money"?delta/1000:delta;
    const tx=db.transaction(()=>{
      const u=db.prepare("SELECT * FROM users WHERE id=?").get(id); if(!u || u.role!=="member") throw new Error("Chỉ được điều chỉnh điểm cho tài khoản thành viên.");
      const next=Number(u.points_balance)+deltaPoints; if(next<0) throw new Error("Số dư khả dụng không được âm.");
      db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(next,next*1000,id);
      logLedger(id,"points","admin_adjust",deltaPoints,next,note+(wallet==="money"?" (quy đổi từ VNĐ)":""));
      return {username:u.username,pointsBalance:next,moneyBalance:next*1000,delta:deltaPoints,note};
    });
    const result=tx.immediate(); res.json({ok:true,...result});
  }catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/admin/user/:id/bank",requireAdmin,(req,res)=>{
  try {
    const target=db.prepare("SELECT role FROM users WHERE id=?").get(Number(req.params.id));
    if(!target || target.role!=="member") throw new Error("Không được sửa ngân hàng của tài khoản Admin bằng chức năng thành viên.");
    const value=[req.body.bankName,req.body.accountName,req.body.accountNumber].map(x=>String(x||"").trim()).join(" | ");
    if(value.split(" | ").some(x=>!x)) throw new Error("Nhập đủ thông tin ngân hàng.");
    const enc=encryptBank(value);
    db.prepare("UPDATE users SET bank_cipher=?,bank_iv=?,bank_tag=? WHERE id=?").run(enc.cipher,enc.iv,enc.tag,Number(req.params.id));
    res.json({ok:true});
  }catch(e){res.status(400).json({error:e.message});}
});
app.get("/api/admin/user/:id/bank",requireAdmin,(req,res)=>{
  try { const u=db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id)); if(!u || u.role!=="member") throw new Error("Chỉ được xem ngân hàng của thành viên.");
    const [bankName,accountName,accountNumber]=decryptBank(u).split(" | ");
    res.json({bank:decryptBank(u),details:{linked:!!u.bank_cipher,bankName:bankName||"",accountName:accountName||"",accountNumber:accountNumber||""}}); } catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/admin/request/:id",requireAdmin,(req,res)=>{
  try {
    const id=Number(req.params.id), action=String(req.body.action||""), adminNote=String(req.body.adminNote||"").trim().slice(0,1000);
    if(!Number.isSafeInteger(id)||id<1) throw new Error("Mã yêu cầu không hợp lệ.");
    const tx=db.transaction(()=>{
      const r=db.prepare("SELECT * FROM requests WHERE id=?").get(id); if(!r) throw new Error("Không tìm thấy yêu cầu.");
      if(r.status!=="pending") throw new Error("Yêu cầu đã được xử lý.");
      const u=db.prepare("SELECT * FROM users WHERE id=?").get(r.user_id);
      if(!u) throw new Error("Không tìm thấy tài khoản thành viên.");
      const reserved=Math.max(0,Number(r.reserved_points||0));
      if(action==="reject") {
        if(!adminNote) throw new Error("Vui lòng nhập lý do từ chối để thành viên nhận được thông báo rõ ràng.");
        if(reserved>0) {
          const balance=Number(u.points_balance)+reserved;
          db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(balance,balance*1000,u.id);
          logLedger(u.id,"points","withdraw_refund",reserved,balance,"Hoàn điểm yêu cầu rút bị từ chối #"+id);
        }
        db.prepare("UPDATE requests SET status='rejected',reserved_points=0,admin_note=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").run(adminNote,id);
      } else if(action==="paid" && r.kind==="withdraw") {
        if(reserved===0) {
          const points=Number(r.amount)/1000;
          if(!Number.isSafeInteger(points)||points<=0||Number(r.amount)%1000!==0) throw new Error("Yêu cầu cũ có số tiền không hợp lệ; cần rà soát thủ công.");
          if(Number(u.points_balance)<points) throw new Error("Số dư khả dụng không đủ để xử lý yêu cầu rút cũ chưa giữ điểm.");
          const balance=Number(u.points_balance)-points;
          db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(balance,balance*1000,u.id);
          logLedger(u.id,"points","withdraw_paid",-points,balance,"Admin xác nhận thanh toán yêu cầu rút cũ #"+id);
        } else {
          logLedger(u.id,"points","withdraw_paid",0,Number(u.points_balance),"Admin xác nhận đã thanh toán yêu cầu rút #" + id);
        }
        db.prepare("UPDATE requests SET status='paid',admin_note=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND status='pending'").run(adminNote,id);
      } else throw new Error("Thao tác không phù hợp với loại yêu cầu.");
    });
    tx.immediate(); res.json({ok:true});
  }catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/admin/report/:id",requireAdmin,(req,res)=>{
  db.prepare("UPDATE reports SET status=?,admin_note=? WHERE id=?").run(String(req.body.status||"reviewed"),String(req.body.adminNote||""),Number(req.params.id)); res.json({ok:true});
});
app.post("/api/admin/post",requireAdmin,(req,res)=>{
  const section=String(req.body.section||"").trim(),title=String(req.body.title||"").trim();
  const body=String(req.body.body||"").trim(),mediaUrl=String(req.body.mediaUrl||"").trim();
  const mediaType=String(req.body.mediaType||"image"),contactUrl=String(req.body.contactUrl||"").trim();
  if(!["home","city","cinema"].includes(section))return res.status(400).json({error:"Vui lòng chọn chuyên mục hợp lệ."});
  if(!["image","video"].includes(mediaType))return res.status(400).json({error:"Loại nội dung không hợp lệ."});
  if(!title&&!body&&!mediaUrl&&!contactUrl)return res.status(400).json({error:"Hãy thêm ảnh, video, liên kết hoặc nội dung trước khi đăng."});
  const validContact=!contactUrl||(contactUrl.startsWith("/")&&!contactUrl.startsWith("//")&&!contactUrl.includes("\\"))||(()=>{try{return ["http:","https:"].includes(new URL(contactUrl).protocol)}catch{return false}})();
  if(!validContact)return res.status(400).json({error:"Liên kết nội dung phải là URL http/https hoặc đường dẫn nội bộ hợp lệ."});
  const finalTitle=title||(mediaType==="video"?"Video mới":mediaUrl?"Ảnh mới":contactUrl?"Liên kết mới":"Nội dung mới");
  db.prepare("INSERT INTO posts(section,title,body,media_url,media_type,contact_url) VALUES(?,?,?,?,?,?)").run(section,finalTitle,body,mediaUrl,mediaType,contactUrl);
  res.json({ok:true,title:finalTitle});
});
app.post("/api/admin/post/:id/update",requireAdmin,(req,res)=>{
  const section=String(req.body.section||"home").trim(),title=String(req.body.title||"").trim();
  const body=String(req.body.body||"").trim(),mediaUrl=String(req.body.mediaUrl||"").trim();
  const mediaType=String(req.body.mediaType||"image"),contactUrl=String(req.body.contactUrl||"").trim();
  if(!["home","city","cinema"].includes(section))return res.status(400).json({error:"Chuyên mục không hợp lệ."});
  if(!title&&!body&&!mediaUrl&&!contactUrl)return res.status(400).json({error:"Nội dung không được để trống."});
  const validContact=!contactUrl||(contactUrl.startsWith("/")&&!contactUrl.startsWith("//")&&!contactUrl.includes("\\"))||(()=>{try{return ["http:","https:"].includes(new URL(contactUrl).protocol)}catch{return false}})();
  if(!validContact)return res.status(400).json({error:"Liên kết nội dung phải là URL http/https hoặc đường dẫn nội bộ hợp lệ."});
  const finalTitle=title||(mediaType==="video"?"Video mới":mediaUrl?"Ảnh mới":contactUrl?"Liên kết mới":"Nội dung mới");
  db.prepare("UPDATE posts SET section=?,title=?,body=?,media_url=?,media_type=?,contact_url=? WHERE id=?").run(section,finalTitle,body,mediaUrl,mediaType,contactUrl,Number(req.params.id));
  res.json({ok:true,title:finalTitle});
});
app.post("/api/admin/upload",requireAdmin,upload.single("file"),(req,res)=>{
  if(!req.file) return res.status(400).json({error:"Chỉ nhận ảnh JPG/PNG/WEBP/GIF hoặc video MP4/WEBM, tối đa 10MB."});
  res.json({ok:true,url:"/uploads/"+req.file.filename,mimeType:req.file.mimetype});
});
app.post("/api/admin/post/:id/delete",requireAdmin,(req,res)=>{db.prepare("DELETE FROM posts WHERE id=?").run(Number(req.params.id));res.json({ok:true});});
app.post("/api/admin/notice",requireAdmin,(req,res)=>{
  const title=String(req.body.title||"").trim(), body=String(req.body.body||"").trim();
  const targetUrl=String(req.body.targetUrl||"").trim();
  if(!title||!body) return res.status(400).json({error:"Nhập tiêu đề và nội dung thông báo."});
  const validTarget=!targetUrl||(targetUrl.startsWith("/")&&!targetUrl.startsWith("//")&&!targetUrl.includes("\\"))||(()=>{try{return ["http:","https:"].includes(new URL(targetUrl).protocol)}catch{return false}})();
  if(!validTarget) return res.status(400).json({error:"Liên kết thông báo phải là URL http/https hoặc đường dẫn nội bộ hợp lệ."});
  db.prepare("INSERT INTO notices(title,body,target_url) VALUES(?,?,?)").run(title,body,targetUrl);res.json({ok:true});
});
app.post("/api/admin/notice/:id/delete",requireAdmin,(req,res)=>{db.prepare("DELETE FROM notices WHERE id=?").run(Number(req.params.id));res.json({ok:true});});

app.get("/",(req,res)=>res.redirect("/login.html"));
app.get("*",(req,res)=>res.sendFile(path.join(__dirname,"public","index.html")));
app.listen(PORT,()=>console.log(`Bonglaicat chạy tại cổng ${PORT}`));
