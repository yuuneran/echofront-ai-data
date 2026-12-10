// 支援者の名前の一覧（supporters.json）を Patreon から作る（2026-12-01）。GitHub Pages 用のリポジトリのいちばん上にコピーして使う。
// ワールドの「支援者の板」が、入ったときにこの JSON を読む（Assets/FPSPvPVR/Scripts/Core/SupportersBoard.cs）。
//
// 使い方：node update-supporters.mjs --out supporters.json
//   環境変数 PATREON_TOKEN：Patreon の「Creator's Access Token」（https://www.patreon.com/portal/registration/register-clients で作る）
//   環境変数 PATREON_CAMPAIGN_ID：（なくてよい）なければ、トークンの持ち主のキャンペーンを使う
//   リポジトリの supporters-overrides.json（なくてよい）：
//     {"hide": ["Patreon のユーザー番号", …], "rename": {"Patreon のユーザー番号": "板に出す名前", …},
//      "anon": ["Patreon のユーザー番号", "sha256:Patreon の名前の SHA-256（16 進）", …]}
//     載せたくないと言われた人を外す・VRChat の名前に置き換える・「匿名の支援者」と出す。番号は --list で出る（名前は公開のファイルに書かない。
//     番号が分からないときは、名前（cleanName のあと）の SHA-256 を "sha256:" を付けて書く）。
//   --list：一覧を作らず、支援者の番号と名前と段を画面に出す（手元で確かめる用。Actions では使わない）
//   環境変数 STATS_URL・STATS_EXPORT_TOKEN（成績サーバー。あれば使う。2026-12-01）：
//     連携のページ（/link）で VRChat の名前を書いた人は、板にその名前を出す（ユーザー「連携したら VRChat の名前」）。
//     段ごとの "vrc"（連携した人の VRChat の名前）は、公開のファイルに出さない（2026-12-03。匿名を選んだ人の名前と段が、だれでも読める形で出てしまうため。
//     ワールドの中で特典を見分ける仕組みを作るときは、名前そのものでなく、塩を混ぜたハッシュで載せる）。
//     いまの支援者の段をサーバーへ送る（5 ドル以上の人の AI に名前を出すため）。
//
// 載せる人：いまの支援者（patron_status が active_patron）で、ティープラン（3 ドル）以上の人。無料のフォローは載せない。
// キャンペーンの持ち主（Ran）は、支援者として出てきても載せない（2026-12-01 ユーザー「私の名前は載せないように」）。
// 段は、いま受け取れる段（currently_entitled_tiers）のうちいちばん高い段。段の名前は下の TIERS（日英）。
// 段の中の並びは、支援を始めた日の早い順。名前は Patreon の名前（full_name）。
// 匿名（2026-12-02 ユーザー「二人だけ匿名にするのは不自然なので、現状の支援者を全て匿名に変更。連携ページから匿名のチェックを外すことで名前を公開できるように」）：
//   はじめは全員が匿名。名前が載るのは、連携のページで「匿名で載せる」の印を外した人だけ（載るのは書いた VRChat の名前。Patreon の名前は載せない）。
//   匿名の人は段の names に入れず、段の anon（人数）に数える。板は名前の後ろに「匿名の支援者」の札をその数だけ並べる。特典（AI の名前）はサーバーが連携の表から付けるので、そのまま残る。
//   overrides の anon の人は、印を外していても匿名にする（運営が止めたいとき）。
// 人数が急に半分より少なくなったら、前の一覧を残して "suspect": true を付ける（下の guard。2026-12-04）。
// 中身が同じなら書き換えない（1 時間ごとの不要なコミットを作らない）。失敗したら今のファイルを残して止まる（Actions が失敗のメールを送る）。

import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

// Patreon の段（2026-12-01 ユーザー）。値段の高い順。値段（セント）で見分ける
const TIERS = [
  { cents: 5000, ja: "ゴールデンプラン", en: "Golden Plan" },
  { cents: 2000, ja: "ディナープラン", en: "Dinner Plan" },
  { cents: 1000, ja: "ランチプラン", en: "Lunch Plan" },
  { cents: 500, ja: "スナックプラン", en: "Snack Plan" },
  { cents: 300, ja: "ティープラン", en: "Tea Plan" },
];
const MAX_NAME = 32;
const API = "https://www.patreon.com/api/oauth2/v2";

const args = process.argv.slice(2);
const outIdx = args.indexOf("--out");
const OUT = outIdx >= 0 ? args[outIdx + 1] : "supporters.json";
const LIST = args.includes("--list");
const TOKEN = process.env.PATREON_TOKEN;
if (!TOKEN) {
  console.error("PATREON_TOKEN がありません（リポジトリの Settings → Secrets and variables → Actions → Secrets に入れる）");
  process.exit(1);
}

async function get(url) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${TOKEN}`, "User-Agent": "EchoFront-supporters" } });
  if (res.status === 401) throw new Error("Patreon のトークンが使えません（期限切れかもしれません。Patreon の開発者のページでトークンを作り直し、PATREON_TOKEN を入れ直してください）");
  if (!res.ok) throw new Error(`Patreon が ${res.status} を返しました：${(await res.text()).slice(0, 200)}`);
  return res.json();
}

/** キャンペーンの番号と、持ち主の Patreon のユーザー番号 */
async function campaign() {
  const j = await get(`${API}/campaigns?include=creator`);
  if (!j.data || j.data.length === 0) throw new Error("このトークンのキャンペーンが見つかりません");
  const c = (process.env.PATREON_CAMPAIGN_ID && j.data.find((x) => x.id === process.env.PATREON_CAMPAIGN_ID)) || j.data[0];
  const creator = c.relationships && c.relationships.creator && c.relationships.creator.data ? String(c.relationships.creator.data.id) : "";
  return { id: c.id, creator };
}

async function members(id) {
  const q = new URLSearchParams({
    include: "currently_entitled_tiers,user",
    "fields[member]": "full_name,patron_status,currently_entitled_amount_cents,pledge_relationship_start",
    "fields[tier]": "amount_cents,title",
    "page[count]": "500",
  });
  let url = `${API}/campaigns/${id}/members?${q}`;
  const out = [];
  const tierCents = new Map();
  for (let page = 0; url && page < 100; page++) {
    const j = await get(url);
    for (const inc of j.included || []) if (inc.type === "tier") tierCents.set(inc.id, inc.attributes.amount_cents || 0);
    for (const m of j.data || []) out.push(m);
    url = j.links && j.links.next ? j.links.next : null;
  }
  return { list: out, tierCents };
}

function cleanName(s) {
  if (typeof s !== "string") return "";
  const t = s.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  return [...t].slice(0, MAX_NAME).join("");
}

function tierOf(cents) {
  for (const t of TIERS) if (cents >= t.cents) return t;
  return null;
}

const STATS_URL = (process.env.STATS_URL || "").replace(/\/+$/, "");
const STATS_TOKEN = process.env.STATS_EXPORT_TOKEN || "";

async function statsLinks() {
  if (!STATS_URL || !STATS_TOKEN) return new Map();
  const res = await fetch(`${STATS_URL}/v2/export/links.json`, { headers: { authorization: `Bearer ${STATS_TOKEN}` } });
  if (!res.ok) throw new Error(`成績サーバーから連携の一覧を読めませんでした（${res.status}）`);
  const j = await res.json();
  return new Map((j.links || []).map((l) => [String(l.id), { vrc: cleanName(l.vrc), anon: Boolean(l.anon) }]));
}

async function statsSync(rows) {
  if (!STATS_URL || !STATS_TOKEN) return;
  const res = await fetch(`${STATS_URL}/v2/export/patrons`, {
    method: "POST",
    headers: { authorization: `Bearer ${STATS_TOKEN}`, "content-type": "application/json" },
    body: JSON.stringify({ patrons: rows.map((r) => ({ id: r.userId, cents: r.tier.cents })) }),
  });
  if (!res.ok) throw new Error(`成績サーバーへ段を送れませんでした（${res.status}）`);
  const j = await res.json();
  console.log(`段を送った（連携 ${j.links} 人・変わった ${j.changed} 人）`);
}

// 急に人数が減ったときの守り（2026-12-04 総ざらい F6。ユーザー「通信の失敗などで急に半分以下になったら、前の一覧を残して板の端に小さく赤字で
// 『不具合により、正常に表示されてない可能性があります。』。同じ結果が 3 日続いたら正しいとして書く」）：
//   前の一覧の人数（名前＋匿名）の半分より少なくなったら、前の段と名前をそのまま残し、"suspect": true と
//   "held": {"count": 新しい人数, "first": "初めてその人数になった日（世界時の日付）"} を足す。板は suspect を見て赤い注意を出す。
//   同じ人数が 3 日目（first から 2 日以上あと）にも出たら、正しいとして新しい一覧を書く（suspect を外す）。人数が変われば first を数え直す。
//   前の一覧が 1 人だけのときは守らない（0 人へ減るのは、ふつうにありえるため）。
const count = (j) => (j && Array.isArray(j.tiers) ? j.tiers.reduce((n, t) => n + (t.names ? t.names.length : 0) + (t.anon || 0), 0) : 0);
function guard(next, beforeText) {
  let prev = null;
  try { prev = beforeText ? JSON.parse(beforeText) : null; } catch { prev = null; }
  const was = count(prev), now = count(next);
  if (!prev || was < 2 || now * 2 >= was) return next;
  const today = new Date().toISOString().slice(0, 10);
  const held = prev.held && prev.held.count === now ? prev.held : { count: now, first: today };
  const days = Math.round((Date.parse(today) - Date.parse(held.first)) / 86400000);
  if (days >= 2) {
    console.log(`人数が ${was} → ${now} のまま 3 日続いたので、正しいとして書く`);
    return next;
  }
  console.log(`人数が ${was} → ${now} に急に減った。前の一覧を残し、板に注意を出す（${held.first} から ${days + 1} 日目）`);
  return { v: prev.v || 1, suspect: true, held, tiers: prev.tiers };
}

const overrides = existsSync("supporters-overrides.json") ? JSON.parse(readFileSync("supporters-overrides.json", "utf8")) : {};
const hide = new Set((overrides.hide || []).map(String));
const rename = overrides.rename || {};
const anonSet = new Set((overrides.anon || []).map(String));
const sha = (t) => "sha256:" + createHash("sha256").update(t, "utf8").digest("hex");

try {
  const camp = await campaign();
  const { list, tierCents } = await members(camp.id);
  const links = await statsLinks();
  const rows = [];
  for (const m of list) {
    const a = m.attributes || {};
    if (a.patron_status !== "active_patron") continue;
    const userId = m.relationships && m.relationships.user && m.relationships.user.data ? String(m.relationships.user.data.id) : "";
    if (camp.creator && userId === camp.creator) continue; // 持ち主は載せない
    let cents = 0;
    const ent = m.relationships && m.relationships.currently_entitled_tiers ? m.relationships.currently_entitled_tiers.data || [] : [];
    for (const t of ent) cents = Math.max(cents, tierCents.get(t.id) || 0);
    if (cents === 0) cents = a.currently_entitled_amount_cents || 0;
    const tier = tierOf(cents);
    if (!tier) continue;
    const link = links.get(userId) || null;
    const vrc = link ? link.vrc : "";
    const name = vrc || cleanName(rename[userId] !== undefined ? rename[userId] : a.full_name);
    const anon = !link || link.anon || !vrc || anonSet.has(userId) || anonSet.has(sha(cleanName(a.full_name))); // 連携して印を外した人だけ名前を出す
    rows.push({ userId, name, vrc, tier, start: a.pledge_relationship_start || "", hidden: hide.has(userId), anon });
  }
  rows.sort((p, q) => (p.start < q.start ? -1 : p.start > q.start ? 1 : 0));
  if (LIST) {
    for (const r of rows) console.log(`${r.userId}\t${r.tier.ja}\t${r.name}${r.vrc ? "\t（連携）" : ""}${r.hidden ? "\t（外す）" : ""}${r.anon ? "\t（匿名）" : ""}`);
    process.exit(0);
  }
  // names：板に出す名前（連携して匿名の印を外した人の VRChat の名前）。匿名の人・板から外した人の名前は、どの欄にも出さない
  const out = {
    v: 1,
    tiers: TIERS.map((t) => ({
      cents: t.cents,
      ja: t.ja,
      en: t.en,
      names: rows.filter((r) => r.tier === t && !r.hidden && !r.anon && r.name).map((r) => r.name),
      anon: rows.filter((r) => r.tier === t && !r.hidden && r.anon).length,
    })),
  };
  const before = existsSync(OUT) ? readFileSync(OUT, "utf8") : "";
  const final = guard(out, before);
  if (!final.suspect) await statsSync(rows); // 疑わしいときは段も送らない（AI の名前が消えないように）
  const text = JSON.stringify(final, null, 1) + "\n";
  if (before === text) {
    console.log("変わっていない");
  } else {
    writeFileSync(OUT, text);
    console.log(`書いた：${OUT}（${final.tiers.map(t => `${t.ja} ${t.names.length}＋匿名 ${t.anon}`).join("・")}${final.suspect ? "。人数が急に減ったので前の一覧のまま" : ""}）`);
  }
} catch (e) {
  console.error(String(e && e.message ? e.message : e));
  process.exit(1);
}
