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
function safeUser(u) {
  return u && { id:u.id, username:u.username, email:u.email, role:u.role, money_balance:u.money_balance,
    points_balance:u.points_balance, locked:!!u.locked, frozen:!!u.frozen, has_bank:!!u.bank_cipher };
}
function currentUser(req) { return req.session.userId ? db.prepare("SELECT * FROM users WHERE id=?").get(req.session.userId) : null; }
function requireAuth(req,res,next) {
  const u=currentUser(req); if(!u) return res.status(401).json({error:"Vui lòng đăng nhập."});
  if(u.locked || u.frozen) return res.status(403).json({error:"Tài khoản đang bị khóa hoặc đóng băng."});
  req.user=u; next();
}
function requireAdmin(req,res,next) {
  const u=currentUser(req); if(!u || u.role!=="admin") return res.status(403).json({error:"Chỉ Admin được phép."});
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
// Bảo vệ trực tiếp cả trang HTML Admin, không chỉ dựa vào guard phía trình duyệt.
app.use((req,res,next)=>{
  if(/^\/admin(?:-[a-z0-9-]+)?\.html$/i.test(req.path)){
    const u=currentUser(req);
    if(!u) return res.redirect(302,"/login.html");
    if(u.role!=="admin" || u.locked || u.frozen) return res.redirect(302,"/home.html");
  }
  next();
});
app.use(express.static(path.join(__dirname,"public")));
const uploadDir=path.join(DATA_DIR,"uploads"); fs.mkdirSync(uploadDir,{recursive:true});
app.use("/uploads",express.static(uploadDir));
const upload=multer({storage:multer.diskStorage({destination:uploadDir,filename:(req,file,cb)=>cb(null,Date.now()+"-"+crypto.randomBytes(5).toString("hex")+path.extname(file.originalname).toLowerCase())}),limits:{fileSize:10*1024*1024},fileFilter:(req,file,cb)=>cb(null,/^(image\/(jpeg|png|webp|gif)|video\/(mp4|webm))$/.test(file.mimetype))});

if(process.env.ADMIN_USERNAME && process.env.ADMIN_PASSWORD) {
  // Đồng bộ quyền cho đúng tài khoản được cấu hình, kể cả khi tài khoản đã tồn tại.
  const configuredAdmin=db.prepare("SELECT id, role FROM users WHERE username = ? COLLATE NOCASE LIMIT 1").get(process.env.ADMIN_USERNAME);
  if(configuredAdmin) {
    if(configuredAdmin.role !== "admin") {
      db.prepare("UPDATE users SET role='admin' WHERE id=?").run(configuredAdmin.id);
      console.log("Đã đồng bộ quyền Admin cho tài khoản ADMIN_USERNAME.");
    }
  } else {
    const exists=db.prepare("SELECT id FROM users WHERE role='admin' LIMIT 1").get();
    if(!exists) {
      const hash=bcrypt.hashSync(process.env.ADMIN_PASSWORD,12);
      db.prepare("INSERT INTO users(username,email,password_hash,role) VALUES(?,?,?,'admin')")
        .run(process.env.ADMIN_USERNAME,process.env.ADMIN_EMAIL||"",hash);
      console.log("Đã tạo tài khoản Admin ban đầu.");
    } else {
      console.warn("ADMIN_USERNAME chưa tồn tại; không tự tạo hoặc cấp quyền cho tài khoản khác.");
    }
  }
}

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
  res.json({ledger:db.prepare("SELECT * FROM ledger WHERE user_id=? ORDER BY id DESC LIMIT 100").all(req.user.id),
    requests:db.prepare("SELECT * FROM requests WHERE user_id=? ORDER BY id DESC LIMIT 100").all(req.user.id),
    votes:db.prepare("SELECT * FROM votes WHERE user_id=? ORDER BY id DESC LIMIT 100").all(req.user.id)});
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
    const maskTail=(value,count)=>{const chars=Array.from(String(value||""));return chars.length>count?chars.slice(0,-count).join("")+"*".repeat(count):"*".repeat(count)};
    res.json({linked:true,bankName,maskedAccountName:maskTail(accountName,5),maskedAccountNumber:maskTail(accountNumber,5)});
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

app.get("/api/admin/overview",requireAdmin,(req,res)=>{
  res.json({
    users:db.prepare("SELECT id,username,email,role,money_balance,points_balance,locked,frozen,created_at FROM users ORDER BY id DESC").all(),
    memberPointStats:db.prepare("SELECT u.id,COALESCE((SELECT SUM(l.amount) FROM ledger l WHERE l.user_id=u.id AND l.wallet='points' AND l.kind='admin_adjust' AND l.amount>0),0) AS total_admin_credited,COALESCE((SELECT SUM(v.points_spent) FROM votes v WHERE v.user_id=u.id),0) AS total_played FROM users u WHERE u.role='member'").all(),
    totalPointsCredited:db.prepare("SELECT COALESCE(SUM(amount),0) AS total FROM ledger WHERE wallet='points' AND amount>0 AND kind='admin_adjust'").get().total,
    requests:db.prepare("SELECT r.*,u.username FROM requests r JOIN users u ON u.id=r.user_id WHERE r.kind='withdraw' ORDER BY r.id DESC LIMIT 200").all(),
    reports:db.prepare("SELECT r.*,u.username FROM reports r LEFT JOIN users u ON u.id=r.user_id ORDER BY r.id DESC LIMIT 200").all(),
    invites:db.prepare("SELECT * FROM invites ORDER BY id DESC LIMIT 100").all(),
    votes:db.prepare("SELECT v.*,u.username FROM votes v JOIN users u ON u.id=v.user_id ORDER BY v.id DESC LIMIT 300").all(),
    voteConfig:readVoteConfig(),
    posts:db.prepare("SELECT * FROM posts ORDER BY id DESC LIMIT 100").all(),
    notices:db.prepare("SELECT * FROM notices ORDER BY id DESC LIMIT 100").all(),
    cityConfig:(()=>{const get=k=>db.prepare("SELECT value FROM app_settings WHERE key=?").get(k)?.value||"";let featured=[];try{featured=JSON.parse(get("city_featured_members")||"[]")}catch{};return {gatherUrl:get("city_gather_url"),supportUrl:get("city_support_url")||process.env.SUPPORT_CONTACT_URL||"",featuredMembers:featured};})()
  });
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
  const username=String(req.body.username||"").trim(), email=String(req.body.email||"").trim();
  if(!/^[a-zA-Z0-9_]{3,24}$/.test(username)) return res.status(400).json({error:"Tên tài khoản 3–24 ký tự, chỉ gồm chữ, số và _."});
  try { db.prepare("UPDATE users SET username=?,email=? WHERE id=?").run(username,email,Number(req.params.id)); res.json({ok:true}); }
  catch(e){res.status(400).json({error:e.message.includes("UNIQUE")?"Tên tài khoản đã tồn tại.":e.message});}
});
app.post("/api/admin/user/:id/status",requireAdmin,(req,res)=>{
  const id=Number(req.params.id), locked=req.body.locked?1:0, frozen=req.body.frozen?1:0;
  if(id===req.user.id) return res.status(400).json({error:"Không thể tự khóa tài khoản Admin đang đăng nhập."});
  db.prepare("UPDATE users SET locked=?,frozen=? WHERE id=?").run(locked,frozen,id); res.json({ok:true});
});
app.post("/api/admin/user/:id/balance",requireAdmin,(req,res)=>{
  try {
    const id=Number(req.params.id), wallet=String(req.body.wallet||"points"), delta=Number(req.body.delta), note=String(req.body.note||"Admin điều chỉnh");
    if(!["money","points"].includes(wallet)||!Number.isSafeInteger(delta)||delta===0||Math.abs(delta)>1000000000) throw new Error("Thông tin điều chỉnh không hợp lệ.");
    if(wallet==="money"&&delta%1000!==0) throw new Error("Điều chỉnh theo VNĐ phải chia hết cho 1.000.");
    const deltaPoints=wallet==="money"?delta/1000:delta;
    const tx=db.transaction(()=>{
      const u=db.prepare("SELECT * FROM users WHERE id=?").get(id); if(!u) throw new Error("Không tìm thấy thành viên.");
      const next=Number(u.points_balance)+deltaPoints; if(next<0) throw new Error("Số dư khả dụng không được âm.");
      db.prepare("UPDATE users SET points_balance=?,money_balance=? WHERE id=?").run(next,next*1000,id);
      logLedger(id,"points","admin_adjust",deltaPoints,next,note+(wallet==="money"?" (quy đổi từ VNĐ)":""));
    }); tx.immediate(); res.json({ok:true});
  }catch(e){res.status(400).json({error:e.message});}
});
app.post("/api/admin/user/:id/bank",requireAdmin,(req,res)=>{
  try {
    const value=[req.body.bankName,req.body.accountName,req.body.accountNumber].map(x=>String(x||"").trim()).join(" | ");
    if(value.split(" | ").some(x=>!x)) throw new Error("Nhập đủ thông tin ngân hàng.");
    const enc=encryptBank(value);
    db.prepare("UPDATE users SET bank_cipher=?,bank_iv=?,bank_tag=? WHERE id=?").run(enc.cipher,enc.iv,enc.tag,Number(req.params.id));
    res.json({ok:true});
  }catch(e){res.status(400).json({error:e.message});}
});
app.get("/api/admin/user/:id/bank",requireAdmin,(req,res)=>{
  try { const u=db.prepare("SELECT * FROM users WHERE id=?").get(Number(req.params.id)); if(!u) throw new Error("Không tìm thấy.");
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
  const section=String(req.body.section||"").trim(), title=String(req.body.title||"").trim();
  if(!section||!title) return res.status(400).json({error:"Thiếu chuyên mục hoặc tiêu đề."});
  const contactUrl=String(req.body.contactUrl||"").trim();
  const validContact=!contactUrl||(contactUrl.startsWith("/")&&!contactUrl.startsWith("//")&&!contactUrl.includes("\\"))||(()=>{try{return ["http:","https:"].includes(new URL(contactUrl).protocol)}catch{return false}})();
  if(!validContact)return res.status(400).json({error:"Liên kết nội dung phải là URL http/https hoặc đường dẫn nội bộ hợp lệ."});
  db.prepare("INSERT INTO posts(section,title,body,media_url,media_type,contact_url) VALUES(?,?,?,?,?,?)")
    .run(section,title,String(req.body.body||""),String(req.body.mediaUrl||""),String(req.body.mediaType||"image"),contactUrl);
  res.json({ok:true});
});
app.post("/api/admin/post/:id/update",requireAdmin,(req,res)=>{
  const title=String(req.body.title||"").trim(); if(!title) return res.status(400).json({error:"Thiếu tiêu đề."});
  const contactUrl=String(req.body.contactUrl||"").trim();
  const validContact=!contactUrl||(contactUrl.startsWith("/")&&!contactUrl.startsWith("//")&&!contactUrl.includes("\\"))||(()=>{try{return ["http:","https:"].includes(new URL(contactUrl).protocol)}catch{return false}})();
  if(!validContact)return res.status(400).json({error:"Liên kết nội dung phải là URL http/https hoặc đường dẫn nội bộ hợp lệ."});
  db.prepare("UPDATE posts SET section=?,title=?,body=?,media_url=?,media_type=?,contact_url=? WHERE id=?").run(String(req.body.section||"home"),title,String(req.body.body||""),String(req.body.mediaUrl||""),String(req.body.mediaType||"image"),contactUrl,Number(req.params.id)); res.json({ok:true});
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
app.listen(PORT,()=>console.log(`ONNIGHTT chạy tại cổng ${PORT}`));
