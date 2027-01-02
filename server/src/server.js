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
      const id=url.searchParams.get("id"); if(!/^\d{7,}$/.test(id||"")) return json(res,400,{error:"Pass a numeric account id."});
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
    const accept=url.pathname.match(/^\/v1\/friend-requests\/(\d+)\/accept$/);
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
    const decline=url.pathname.match(/^\/v1\/friend-requests\/(\d+)\/decline$/);
    if(req.method==="POST" && decline) {
      const q=await pool.query("UPDATE friend_requests SET status='declined',updated_at=now() WHERE request_id=$1 AND receiver_id=$2 AND status='pending' RETURNING request_id",[decline[1],me]);
      return q.rowCount?json(res,200,{status:"declined"}):json(res,404,{error:"Pending request not found."});
    }
    if(req.method==="DELETE" && url.pathname.startsWith("/v1/friends/")) {
      const raw=url.pathname.slice("/v1/friends/".length); let target;
      try{if(!/^\d{7,}$/.test(raw)) throw new Error(); target=BigInt(raw);}catch{return json(res,400,{error:"Invalid account id."});}
      if(target===me) return json(res,400,{error:"Invalid friend id."});
      const low=me<target?me:target, high=me<target?target:me;
      const c=await pool.query("DELETE FROM friendships WHERE account_low=$1 AND account_high=$2 RETURNING account_low",[low,high]);
      return c.rowCount?json(res,200,{status:"removed"}):json(res,404,{error:"Friendship not found."});
    }
    if(req.method==="GET" && url.pathname==="/v1/friends") {
      const q=await pool.query("SELECT a.account_id,a.nickname FROM friendships f JOIN accounts a ON a.account_id=CASE WHEN f.account_low=$1 THEN f.account_high ELSE f.account_low END WHERE f.account_low=$1 OR f.account_high=$1 ORDER BY a.nickname",[me]);
      return json(res,200,{friends:q.rows.map(x=>({id:String(x.account_id),nickname:x.nickname,status:"unknown"})),presenceNote:"Live online status requires the realtime presence gateway."});
    }

    if(req.method==="POST" && url.pathname==="/v1/lobbies") {
      const b=await body(req), queueType=b.queueType;
      if(!["ranked_5v5","faceit_5v5","team_deathmatch","private"].includes(queueType)) return json(res,400,{error:"Unsupported queueType."});
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const active=await c.query("SELECT lobby_id FROM lobby_members WHERE account_id=$1 AND left_at IS NULL",[me]);
        if(active.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"You are already in an active lobby.",lobbyId:active.rows[0].lobby_id});}
        const l=await c.query("INSERT INTO lobbies(host_id,queue_type) VALUES($1,$2) RETURNING lobby_id,queue_type,status,created_at",[me,queueType]);
        await c.query("INSERT INTO lobby_members(lobby_id,account_id,team,ready) VALUES($1,$2,1,false)",[l.rows[0].lobby_id,me]);
        await c.query("COMMIT"); return json(res,201,{lobby:{id:l.rows[0].lobby_id,queueType,status:l.rows[0].status,hostId:String(me),players:[{id:String(me),team:1,ready:false}]}});
      }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
    }
    const lobbyMatch=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})$/i);
    if(req.method==="GET" && lobbyMatch) {
      const q=await pool.query("SELECT l.lobby_id,l.host_id,l.queue_type,l.status,l.created_at,m.account_id,m.team,m.ready,a.nickname FROM lobbies l LEFT JOIN lobby_members m ON m.lobby_id=l.lobby_id AND m.left_at IS NULL LEFT JOIN accounts a ON a.account_id=m.account_id WHERE l.lobby_id=$1 ORDER BY m.joined_at",[lobbyMatch[1]]);
      if(!q.rowCount) return json(res,404,{error:"Lobby not found."});
      const x=q.rows[0]; return json(res,200,{lobby:{id:x.lobby_id,hostId:String(x.host_id),queueType:x.queue_type,status:x.status,createdAt:x.created_at,players:q.rows.filter(v=>v.account_id!==null).map(v=>({id:String(v.account_id),nickname:v.nickname,team:v.team,ready:v.ready})),maxPlayers:10}});
    }
    const joinLobby=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})\/join$/i);
    if(req.method==="POST" && joinLobby) {
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const l=await c.query("SELECT lobby_id,status FROM lobbies WHERE lobby_id=$1 FOR UPDATE",[joinLobby[1]]);
        if(!l.rowCount || l.rows[0].status!=="open"){await c.query("ROLLBACK");return json(res,404,{error:"Open lobby not found."});}
        const existing=await c.query("SELECT lobby_id FROM lobby_members WHERE account_id=$1 AND left_at IS NULL",[me]);
        if(existing.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"You are already in an active lobby."});}
        const counts=await c.query("SELECT team,count(*)::int AS n FROM lobby_members WHERE lobby_id=$1 AND left_at IS NULL GROUP BY team",[joinLobby[1]]);
        const count=counts.reduce((n,x)=>n+x.n,0); if(count>=10){await c.query("ROLLBACK");return json(res,409,{error:"Lobby is full."});}
        const n1=counts.find(x=>x.team===1)?.n||0, n2=counts.find(x=>x.team===2)?.n||0;
        const team=n1<=n2?1:2; if((team===1?n1:n2)>=5){await c.query("ROLLBACK");return json(res,409,{error:"Both teams are full."});}
        await c.query("INSERT INTO lobby_members(lobby_id,account_id,team,ready) VALUES($1,$2,$3,false)",[joinLobby[1],me,team]);
        await c.query("COMMIT"); return json(res,200,{status:"joined",team});
      }catch(e){await c.query("ROLLBACK");if(e.code==="23505")return json(res,409,{error:"You are already in an active lobby."});throw e;}finally{c.release();}
    }
    const leaveLobby=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})\/leave$/i);
    if(req.method==="POST" && leaveLobby) {
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const l=await c.query("SELECT lobby_id,host_id,status FROM lobbies WHERE lobby_id=$1 FOR UPDATE",[leaveLobby[1]]);
        if(!l.rowCount || l.rows[0].status!=="open"){await c.query("ROLLBACK");return json(res,404,{error:"Open lobby not found."});}
        const gone=await c.query("UPDATE lobby_members SET left_at=now(),ready=false WHERE lobby_id=$1 AND account_id=$2 AND left_at IS NULL RETURNING account_id",[leaveLobby[1],me]);
        if(!gone.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"You are not in this lobby."});}
        if(BigInt(l.rows[0].host_id)===me){
          const next=await c.query("SELECT account_id FROM lobby_members WHERE lobby_id=$1 AND left_at IS NULL ORDER BY joined_at LIMIT 1",[leaveLobby[1]]);
          if(next.rowCount) await c.query("UPDATE lobbies SET host_id=$2 WHERE lobby_id=$1",[leaveLobby[1],next.rows[0].account_id]);
          else await c.query("UPDATE lobbies SET status='closed' WHERE lobby_id=$1",[leaveLobby[1]]);
        }
        await c.query("COMMIT"); return json(res,200,{status:"left"});
      }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
    }
    const readyLobby=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})\/ready$/i);
    if(req.method==="PATCH" && readyLobby) {
      const b=await body(req); if(typeof b.ready!=="boolean") return json(res,400,{error:"ready must be true or false."});
      const q=await pool.query("UPDATE lobby_members m SET ready=$3 FROM lobbies l WHERE m.lobby_id=$1 AND m.account_id=$2 AND m.left_at IS NULL AND l.lobby_id=m.lobby_id AND l.status='open' RETURNING m.ready",[readyLobby[1],me,b.ready]);
      return q.rowCount?json(res,200,{ready:q.rows[0].ready}):json(res,404,{error:"Open lobby membership not found."});
    }
    const startLobby=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})\/start$/i);
    if(req.method==="POST" && startLobby) {
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const l=await c.query("SELECT lobby_id,host_id,queue_type,status FROM lobbies WHERE lobby_id=$1 FOR UPDATE",[startLobby[1]]);
        if(!l.rowCount || l.rows[0].status!=="open"){await c.query("ROLLBACK");return json(res,404,{error:"Open lobby not found."});}
        if(BigInt(l.rows[0].host_id)!==me){await c.query("ROLLBACK");return json(res,403,{error:"Only the lobby host can start the match."});}
        const members=await c.query("SELECT account_id,team,ready FROM lobby_members WHERE lobby_id=$1 AND left_at IS NULL ORDER BY joined_at",[startLobby[1]]);
        if(members.rowCount!==10 || members.rows.some(x=>!x.ready) || members.rows.filter(x=>x.team===1).length!==5 || members.rows.filter(x=>x.team===2).length!==5){await c.query("ROLLBACK");return json(res,409,{error:"A match requires 10 ready players, exactly 5 on each team."});}
        const m=await c.query("INSERT INTO matches(queue_type,status) VALUES($1,'created') RETURNING match_id",[l.rows[0].queue_type]);
        for(const p of members.rows) await c.query("INSERT INTO match_players(match_id,account_id,team) VALUES($1,$2,$3)",[m.rows[0].match_id,p.account_id,p.team]);
        await c.query("UPDATE lobbies SET status='in_match' WHERE lobby_id=$1",[startLobby[1]]);
        await c.query("COMMIT"); return json(res,201,{status:"match_created",matchId:m.rows[0].match_id});
      }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
    }


    if(req.method==="GET" && url.pathname==="/v1/lobby-invites") {
      const q=await pool.query("SELECT i.invite_id,i.lobby_id,i.inviter_id,i.created_at,a.nickname AS inviter_nickname,l.queue_type FROM lobby_invites i JOIN accounts a ON a.account_id=i.inviter_id JOIN lobbies l ON l.lobby_id=i.lobby_id WHERE i.invitee_id=$1 AND i.status='pending' AND l.status='open' ORDER BY i.created_at DESC",[me]);
      return json(res,200,{invites:q.rows.map(x=>({id:String(x.invite_id),lobbyId:x.lobby_id,inviter:{id:String(x.inviter_id),nickname:x.inviter_nickname},queueType:x.queue_type,createdAt:x.created_at}))});
    }
    const inviteLobby=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})\/invites$/i);
    if(req.method==="POST" && inviteLobby) {
      const b=await body(req); let target;
      try{if(!/^\d{7,}$/.test(String(b.accountId||""))) throw new Error(); target=BigInt(b.accountId);}catch{return json(res,400,{error:"Invalid accountId."});}
      if(target===me) return json(res,400,{error:"You cannot invite yourself."});
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const l=await c.query("SELECT lobby_id,status FROM lobbies WHERE lobby_id=$1 FOR UPDATE",[inviteLobby[1]]);
        if(!l.rowCount || l.rows[0].status!=="open"){await c.query("ROLLBACK");return json(res,404,{error:"Open lobby not found."});}
        const member=await c.query("SELECT 1 FROM lobby_members WHERE lobby_id=$1 AND account_id=$2 AND left_at IS NULL",[inviteLobby[1],me]);
        if(!member.rowCount){await c.query("ROLLBACK");return json(res,403,{error:"Only lobby members can invite players."});}
        const friend=await c.query("SELECT 1 FROM friendships WHERE account_low=LEAST($1::bigint,$2::bigint) AND account_high=GREATEST($1::bigint,$2::bigint)",[me,target]);
        if(!friend.rowCount){await c.query("ROLLBACK");return json(res,403,{error:"You can invite friends only."});}
        const exists=await c.query("SELECT account_id FROM accounts WHERE account_id=$1",[target]);
        if(!exists.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"Player not found."});}
        const count=await c.query("SELECT count(*)::int AS n FROM lobby_members WHERE lobby_id=$1 AND left_at IS NULL",[inviteLobby[1]]);
        if(count.rows[0].n>=10){await c.query("ROLLBACK");return json(res,409,{error:"Lobby is full."});}
        const active=await c.query("SELECT 1 FROM lobby_members WHERE account_id=$1 AND left_at IS NULL",[target]);
        if(active.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"Player is already in a lobby."});}
        const old=await c.query("SELECT invite_id FROM lobby_invites WHERE lobby_id=$1 AND invitee_id=$2 AND status='pending'",[inviteLobby[1],target]);
        if(old.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"Invitation already pending."});}
        const inv=await c.query("INSERT INTO lobby_invites(lobby_id,inviter_id,invitee_id) VALUES($1,$2,$3) RETURNING invite_id",[inviteLobby[1],me,target]);
        await c.query("COMMIT"); return json(res,201,{inviteId:String(inv.rows[0].invite_id),status:"pending"});
      }catch(e){await c.query("ROLLBACK");if(e.code==="23505")return json(res,409,{error:"Invitation already pending."});throw e;}finally{c.release();}
    }
    const acceptInvite=url.pathname.match(/^\/v1\/lobby-invites\/(\d+)\/accept$/);
    if(req.method==="POST" && acceptInvite) {
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const inv=await c.query("SELECT invite_id,lobby_id FROM lobby_invites WHERE invite_id=$1 AND invitee_id=$2 AND status='pending' FOR UPDATE",[acceptInvite[1],me]);
        if(!inv.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"Pending invitation not found."});}
        const l=await c.query("SELECT lobby_id,status FROM lobbies WHERE lobby_id=$1 FOR UPDATE",[inv.rows[0].lobby_id]);
        if(!l.rowCount || l.rows[0].status!=="open"){await c.query("UPDATE lobby_invites SET status='expired' WHERE invite_id=$1",[acceptInvite[1]]);await c.query("COMMIT");return json(res,410,{error:"Lobby is no longer open."});}
        const active=await c.query("SELECT 1 FROM lobby_members WHERE account_id=$1 AND left_at IS NULL",[me]);
        if(active.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"Leave your current lobby before accepting."});}
        const counts=await c.query("SELECT team,count(*)::int AS n FROM lobby_members WHERE lobby_id=$1 AND left_at IS NULL GROUP BY team",[inv.rows[0].lobby_id]);
        const n1=counts.find(x=>x.team===1)?.n||0,n2=counts.find(x=>x.team===2)?.n||0;
        if(n1+n2>=10){await c.query("ROLLBACK");return json(res,409,{error:"Lobby is full."});}
        const team=n1<=n2?1:2;
        await c.query("INSERT INTO lobby_members(lobby_id,account_id,team,ready) VALUES($1,$2,$3,false)",[inv.rows[0].lobby_id,me,team]);
        await c.query("UPDATE lobby_invites SET status='accepted' WHERE invite_id=$1",[acceptInvite[1]]);
        await c.query("COMMIT");return json(res,200,{status:"joined",lobbyId:inv.rows[0].lobby_id,team});
      }catch(e){await c.query("ROLLBACK");if(e.code==="23505")return json(res,409,{error:"You are already in a lobby."});throw e;}finally{c.release();}
    }
    const declineInvite=url.pathname.match(/^\/v1\/lobby-invites\/(\d+)\/decline$/);
    if(req.method==="POST" && declineInvite) {
      const q=await pool.query("UPDATE lobby_invites SET status='declined' WHERE invite_id=$1 AND invitee_id=$2 AND status='pending' RETURNING invite_id",[declineInvite[1],me]);
      return q.rowCount?json(res,200,{status:"declined"}):json(res,404,{error:"Pending invitation not found."});
    }
    const changeTeam=url.pathname.match(/^\/v1\/lobbies\/([0-9a-f-]{36})\/team$/i);
    if(req.method==="PATCH" && changeTeam) {
      const b=await body(req),team=Number(b.team);
      if(![1,2].includes(team)) return json(res,400,{error:"team must be 1 or 2."});
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        const l=await c.query("SELECT status FROM lobbies WHERE lobby_id=$1 FOR UPDATE",[changeTeam[1]]);
        if(!l.rowCount || l.rows[0].status!=="open"){await c.query("ROLLBACK");return json(res,404,{error:"Open lobby not found."});}
        const current=await c.query("SELECT team FROM lobby_members WHERE lobby_id=$1 AND account_id=$2 AND left_at IS NULL FOR UPDATE",[changeTeam[1],me]);
        if(!current.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"You are not in this lobby."});}
        const count=await c.query("SELECT count(*)::int AS n FROM lobby_members WHERE lobby_id=$1 AND team=$2 AND left_at IS NULL",[changeTeam[1],team]);
        if(current.rows[0].team!==team && count.rows[0].n>=5){await c.query("ROLLBACK");return json(res,409,{error:"That team is full."});}
        await c.query("UPDATE lobby_members SET team=$3,ready=false WHERE lobby_id=$1 AND account_id=$2",[changeTeam[1],me,team]);
        await c.query("COMMIT");return json(res,200,{status:"team_changed",team,ready:false});
      }catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
    }


    if(req.method==="POST" && url.pathname==="/v1/matchmaking/queue") {
      const b=await body(req), mode=b.mode;
      if(!["standard","faceit"].includes(mode)) return json(res,400,{error:"mode must be standard or faceit."});
      const queueType=mode==="standard"?"ranked_5v5":"faceit_5v5";
      const c=await pool.connect(); try{
        await c.query("BEGIN");
        await c.query("SELECT pg_advisory_xact_lock(hashtext($1))",[mode]);
        const rating=await c.query("SELECT rating_value FROM player_ratings WHERE account_id=$1 AND rating_mode=$2",[me,mode]);
        if(!rating.rowCount){await c.query("ROLLBACK");return json(res,404,{error:"Player rating not found."});}
        const activeLobby=await c.query("SELECT 1 FROM lobby_members WHERE account_id=$1 AND left_at IS NULL",[me]);
        if(activeLobby.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"Leave your lobby before entering matchmaking."});}
        const active=await c.query("SELECT queue_id,status,match_id FROM matchmaking_queue WHERE account_id=$1 AND status IN ('waiting','matched') ORDER BY queued_at DESC LIMIT 1",[me]);
        if(active.rowCount){await c.query("ROLLBACK");return json(res,409,{error:"You already have an active matchmaking entry.",queueId:String(active.rows[0].queue_id),status:active.rows[0].status,matchId:active.rows[0].match_id});}
        const ins=await c.query("INSERT INTO matchmaking_queue(account_id,rating_mode,rating_snapshot) VALUES($1,$2,$3) RETURNING queue_id,queued_at",[me,mode,rating.rows[0].rating_value]);
        const poolRows=await c.query("SELECT queue_id,account_id,rating_snapshot,queued_at FROM matchmaking_queue WHERE rating_mode=$1 AND status='waiting' AND rating_snapshot BETWEEN $2-250 AND $2+250 ORDER BY queued_at ASC LIMIT 10 FOR UPDATE SKIP LOCKED",[mode,rating.rows[0].rating_value]);
        if(poolRows.rowCount<10){
          await c.query("COMMIT");return json(res,202,{status:"waiting",queueId:String(ins.rows[0].queue_id),mode,playersFound:poolRows.rowCount,playersNeeded:10});
        }
        const players=[...poolRows.rows].sort((a,b)=>b.rating_snapshot-a.rating_snapshot);
        const team1=[0,3,4,7,8], team2=[1,2,5,6,9];
        const match=await c.query("INSERT INTO matches(queue_type,status) VALUES($1,'created') RETURNING match_id",[queueType]);
        for(let i=0;i<players.length;i++){
          const team=team1.includes(i)?1:2;
          await c.query("INSERT INTO match_players(match_id,account_id,team) VALUES($1,$2,$3)",[match.rows[0].match_id,players[i].account_id,team]);
        }
        const ids=players.map(p=>p.queue_id);
        await c.query("UPDATE matchmaking_queue SET status='matched',match_id=$2,matched_at=now() WHERE queue_id=ANY($1::bigint[])",[ids,match.rows[0].match_id]);
        await c.query("COMMIT");
        return json(res,201,{status:"matched",queueId:String(ins.rows[0].queue_id),matchId:match.rows[0].match_id,mode,players:players.map((p,i)=>({accountId:String(p.account_id),rating:p.rating_snapshot,team:team1.includes(i)?1:2}))});
      }catch(e){await c.query("ROLLBACK");if(e.code==="23505")return json(res,409,{error:"You already have an active queue entry."});throw e;}finally{c.release();}
    }
    if(req.method==="GET" && url.pathname==="/v1/matchmaking/status") {
      const q=await pool.query("SELECT queue_id,rating_mode,status,match_id,queued_at,matched_at FROM matchmaking_queue WHERE account_id=$1 AND status IN ('waiting','matched') ORDER BY queued_at DESC LIMIT 1",[me]);
      return q.rowCount?json(res,200,{queue:{id:String(q.rows[0].queue_id),mode:q.rows[0].rating_mode,status:q.rows[0].status,matchId:q.rows[0].match_id,queuedAt:q.rows[0].queued_at,matchedAt:q.rows[0].matched_at}}):json(res,200,{queue:null});
    }
    if(req.method==="DELETE" && url.pathname==="/v1/matchmaking/queue") {
      const q=await pool.query("UPDATE matchmaking_queue SET status='cancelled' WHERE account_id=$1 AND status='waiting' RETURNING queue_id",[me]);
      return q.rowCount?json(res,200,{status:"cancelled",queueId:String(q.rows[0].queue_id)}):json(res,404,{error:"No waiting queue entry found."});
    }

    return json(res,404,{error:"Route not found."});
  } catch(e) { if(e.message==="BODY_TOO_LARGE") return json(res,413,{error:"Request too large."}); if(e instanceof SyntaxError) return json(res,400,{error:"Invalid JSON."}); console.error(e); return json(res,500,{error:"Internal server error."}); }
};
http.createServer((req,res)=>{ route(req,res); }).listen(port,"0.0.0.0",()=>console.log("NEXT STRIKE API listening on "+port));
