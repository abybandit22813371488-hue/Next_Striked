import http from "node:http";
import crypto from "node:crypto";
import pg from "pg";

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.PGSSL === "true" ? { rejectUnauthorized: false } : undefined });
const secret = process.env.JWT_SECRET;
if (!process.env.DATABASE_URL || !secret || secret.length < 32) {
  throw new Error("Set DATABASE_URL and JWT_SECRET (at least 32 characters).");
}
const port = Number(process.env.PORT || 8080);
const json = (res, status, data) => { res.writeHead(status, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify(data)); };
const tokenFor = (id) => {
  const payload = Buffer.from(JSON.stringify({ sub: String(id), exp: Math.floor(Date.now()/1000)+60*60*24*14 })).toString("base64url");
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return payload + "." + sig;
};
const auth = (req) => {
  const raw = req.headers.authorization || "";
  const token = raw.startsWith("Bearer ") ? raw.slice(7) : "";
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = crypto.createHmac("sha256", secret).update(payload).digest();
  let actual; try { actual = Buffer.from(sig, "base64url"); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try { const data = JSON.parse(Buffer.from(payload, "base64url").toString()); return data.exp > Date.now()/1000 ? BigInt(data.sub) : null; } catch { return null; }
};
async function body(req) {
  let raw = ""; for await (const chunk of req) { raw += chunk; if (raw.length > 16384) throw new Error("BODY_TOO_LARGE"); }
  return raw ? JSON.parse(raw) : {};
}
const clean = (s, max=24) => typeof s === "string" ? s.trim().slice(0,max) : "";
const route = async (req, res) => {
  try {
    const url = new URL(req.url, "http://localhost");
    if (req.method === "GET" && url.pathname === "/health") return json(res,200,{ok:true,service:"NEXT STRIKE API"});
    if (req.method === "POST" && url.pathname === "/v1/accounts") {
      const b = await body(req), nickname = clean(b.nickname), password = typeof b.password === "string" ? b.password : "";
      if (!/^[A-Za-z0-9_]{3,24}$/.test(nickname) || password.length < 8 || password.length > 128) return json(res,400,{error:"Nickname: 3-24 letters/numbers/underscore; password: 8-128 characters."});
      const salt = crypto.randomBytes(16), hash = await new Promise((ok,fail)=>crypto.scrypt(password,salt,64,(e,v)=>e?fail(e):ok(v)));
      const passwordHash = "scrypt$"+salt.toString("hex")+"$"+hash.toString("hex");
      const c = await pool.connect();
      try {
        await c.query("BEGIN");
        const a = await c.query("INSERT INTO accounts(nickname,password_hash) VALUES($1,$2) RETURNING account_id,nickname,created_at",[nickname,passwordHash]);
        await c.query("INSERT INTO wallets(account_id,balance) VALUES($1,0)",[a.rows[0].account_id]);
        await c.query("INSERT INTO player_ratings(account_id,rating_mode,rating_value,rank_key) VALUES($1,'standard',1000,'unranked'),($1,'faceit',1000,'level_3')",[a.rows[0].account_id]);
        await c.query("COMMIT");
        return json(res,201,{account:{id:String(a.rows[0].account_id),nickname:a.rows[0].nickname,createdAt:a.rows[0].created_at},token:tokenFor(a.rows[0].account_id)});
      } catch(e) { await c.query("ROLLBACK"); if(e.code==="23505") return json(res,409,{error:"Nickname already exists."}); throw e; } finally { c.release(); }
    }
    if (req.method === "POST" && url.pathname === "/v1/sessions") {
      const b=await body(req), nickname=clean(b.nickname), password=typeof b.password==="string"?b.password:"";
      const q=await pool.query("SELECT account_id,nickname,password_hash,is_banned FROM accounts WHERE lower(nickname)=lower($1)",[nickname]);
      const a=q.rows[0]; if(!a || a.is_banned) return json(res,401,{error:"Invalid credentials or account unavailable."});
      const [kind,saltHex,hashHex]=(a.password_hash||"").split("$"); if(kind!=="scrypt") return json(res,401,{error:"Invalid credentials."});
      const derived=await new Promise((ok,fail)=>crypto.scrypt(password,Buffer.from(saltHex,"hex"),64,(e,v)=>e?fail(e):ok(v)));
      const expected=Buffer.from(hashHex,"hex"); if(derived.length!==expected.length || !crypto.timingSafeEqual(derived,expected)) return json(res,401,{error:"Invalid credentials."});
      await pool.query("UPDATE accounts SET last_seen_at=now() WHERE account_id=$1",[a.account_id]);
      return json(res,200,{account:{id:String(a.account_id),nickname:a.nickname},token:tokenFor(a.account_id)});
    }
    const me=auth(req); if(!me) return json(res,401,{error:"Bearer token required."});
    if(req.method==="GET" && url.pathname==="/v1/me") {
      const q=await pool.query("SELECT account_id,nickname,created_at FROM accounts WHERE account_id=$1",[me]);
      if(!q.rowCount) return json(res,404,{error:"Account not found."});
      return json(res,200,{account:{id:String(q.rows[0].account_id),nickname:q.rows[0].nickname,createdAt:q.rows[0].created_at}});
    }
    if(req.method==="GET" && url.pathname==="/v1/players") {
      const id=url.searchParams.get("id"); if(!/^\\d{7,}$/.test(id||"")) return json(res,400,{error:"Pass a numeric account id."});
      const q=await pool.query("SELECT account_id,nickname FROM accounts WHERE account_id=$1",[id]);
      return q.rowCount?json(res,200,{player:{id:String(q.rows[0].account_id),nickname:q.rows[0].nickname}}):json(res,404,{error:"Player not found."});
    }
    if(req.method==="POST" && url.pathname==="/v1/friend-requests") {
      const b=await body(req); let target; try{target=BigInt(b.accountId)}catch{return json(res,400,{error:"Invalid accountId."});}
      if(target===me) return json(res,400,{error:"You cannot add yourself."});
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const exists=await c.query("SELECT account_id FROM accounts WHERE account_id=$1",[target]);
        if(!exists.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"Player not found."});}
        const low=me<target?me:target, high=me<target?target:me;
        const already=await c.query("SELECT 1 FROM friendships WHERE account_low=$1 AND account_high=$2",[low,high]);
        if(already.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"Already friends."});}
        const pending=await c.query("SELECT request_id FROM friend_requests WHERE status='pending' AND ((sender_id=$1 AND receiver_id=$2) OR (sender_id=$2 AND receiver_id=$1))",[me,target]);
        if(pending.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"A pending request already exists."});}
        const r=await c.query("INSERT INTO friend_requests(sender_id,receiver_id) VALUES($1,$2) RETURNING request_id",[me,target]);
        await c.query("COMMIT"); return json(res,201,{requestId:String(r.rows[0].request_id),status:"pending"});
      }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
    }
    if(req.method==="GET" && url.pathname==="/v1/friend-requests") {
      const q=await pool.query("SELECT r.request_id,r.sender_id,r.receiver_id,r.created_at,a.nickname AS sender_nickname,b.nickname AS receiver_nickname FROM friend_requests r JOIN accounts a ON a.account_id=r.sender_id JOIN accounts b ON b.account_id=r.receiver_id WHERE r.status='pending' AND (r.sender_id=$1 OR r.receiver_id=$1) ORDER BY r.created_at DESC",[me]);
      return json(res,200,{requests:q.rows.map(x=>({id:String(x.request_id),sender:{id:String(x.sender_id),nickname:x.sender_nickname},receiver:{id:String(x.receiver_id),nickname:x.receiver_nickname},createdAt:x.created_at}))});
    }
    const accept=url.pathname.match(/^\\/v1\\/friend-requests\\/(\\d+)\\/accept$/);
    if(req.method==="POST" && accept) {
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const q=await c.query("SELECT request_id,sender_id,receiver_id FROM friend_requests WHERE request_id=$1 AND receiver_id=$2 AND status='pending' FOR UPDATE",[accept[1],me]);
        if(!q.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"Pending request not found."});}
        const r=q.rows[0], low=BigInt(r.sender_id)<BigInt(r.receiver_id)?r.sender_id:r.receiver_id, high=BigInt(r.sender_id)<BigInt(r.receiver_id)?r.receiver_id:r.sender_id;
        await c.query("INSERT INTO friendships(account_low,account_high) VALUES($1,$2) ON CONFLICT DO NOTHING",[low,high]);
        await c.query("UPDATE friend_requests SET status='accepted',updated_at=now() WHERE request_id=$1",[r.request_id]);
        await c.query("COMMIT"); return json(res,200,{status:"accepted"});
      }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
    }
    const decline=url.pathname.match(/^\\/v1\\/friend-requests\\/(\\d+)\\/decline$/);
    if(req.method==="POST" && decline) {
      const q=await pool.query("UPDATE friend_requests SET status='declined',updated_at=now() WHERE request_id=$1 AND receiver_id=$2 AND status='pending' RETURNING request_id",[decline[1],me]);
      return q.rowCount?json(res,200,{status:"declined"}):json(res,404,{error:"Pending request not found."});
    }
    if(req.method==="DELETE" && url.pathname.startsWith("/v1/friends/")) {
      const raw=url.pathname.slice("/v1/friends/".length); let target;
      try{if(!/^\\d{7,}$/.test(raw)) throw new Error(); target=BigInt(raw);}catch{return json(res,400,{error:"Invalid account id."});}
      if(target===me) return json(res,400,{error:"Invalid friend id."});
      const low=me<target?me:target, high=me<target?target:me;
      const c=await pool.query("DELETE FROM friendships WHERE account_low=$1 AND account_high=$2 RETURNING account_low",[low,high]);
      return c.rowCount?json(res,200,{status:"removed"}):json(res,404,{error:"Friendship not found."});
    }
    if(req.method==="GET" && url.pathname==="/v1/friends") {
      const q=await pool.query("SELECT a.account_id,a.nickname FROM friendships f JOIN accounts a ON a.account_id=CASE WHEN f.account_low=$1 THEN f.account_high ELSE f.account_low END WHERE f.account_low=$1 OR f.account_high=$1 ORDER BY a.nickname",[me]);
      return json(res,200,{friends:q.rows.map(x=>({id:String(x.account_id),nickname:x.nickname,status:"unknown"})),presenceNote:"Live online status requires the realtime presence gateway."});
    }
    return json(res,404,{error:"Route not found."});
  } catch(e) { if(e.message==="BODY_TOO_LARGE") return json(res,413,{error:"Request too large."}); if(e instanceof SyntaxError) return json(res,400,{error:"Invalid JSON."}); console.error(e); return json(res,500,{error:"Internal server error."}); }
};
http.createServer((req,res)=>{ route(req,res); }).listen(port,"0.0.0.0",()=>console.log("NEXT STRIKE API listening on "+port));
