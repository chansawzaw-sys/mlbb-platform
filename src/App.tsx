import { Component, createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SafeAreaTopScrim } from "@hatch/space-sdk/client";
import { api, storeSession, clearSession, currentSession, SESSION_EXPIRED_EVENT, type ApiResponse } from "./api";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import { InstallBar, promptInstall, useInstallPrompt } from "./install";
import { pushSupport, currentPushSubscription, subscribePush, localPushEndpoint } from "./push";
import { useAutoUpdate, useUpdateBlocker } from "./autoUpdate";
import hero1 from "./assets/hero1.webp";
import hero2 from "./assets/hero2.webp";
import hero3 from "./assets/hero3.webp";
import mode1v1Art from "./assets/mode-1v1.webp";
import modeClassicArt from "./assets/mode-classic.webp";
import modeBrawlArt from "./assets/mode-brawl.webp";
import roleMageArt from "./assets/role-mage.webp";
import roleFighterArt from "./assets/role-fighter.webp";
import roleAssassinArt from "./assets/role-assassin.webp";
import roleMarksmanArt from "./assets/role-marksman.webp";
import tileChallengeArt from "./assets/tile-challenge.webp";
import tileTournamentArt from "./assets/tile-tournament.webp";
import tileLeaderboardArt from "./assets/tile-leaderboard.webp";
import tileDiamondArt from "./assets/tile-diamond.webp";
import tileWalletArt from "./assets/tile-wallet.webp";
import tileTeamArt from "./assets/tile-team.webp";
import backdropArenaArt from "./assets/backdrop-arena.webp";
import bannerDiamondArt from "./assets/banner-diamond.webp";
import homeWallpaperArt from "./assets/home-wallpaper.webp";
import wallVsArt from "./assets/wall-vs.webp";
import wallTrophyArt from "./assets/wall-trophy.webp";
import wallCrystalArt from "./assets/wall-crystal.webp";
import wallGateArt from "./assets/wall-gate.webp";
import wallCastleArt from "./assets/wall-castle.webp";
import appIcon from "./assets/app-icon.png";

const FIELDS = actionFields<typeof Actions>();

type Bootstrap = ApiResponse<typeof api, "getBootstrap">;
type Player = Bootstrap["players"][number];
type Settings = Bootstrap["settings"];
type DiamondPackage = Bootstrap["diamond_packages"][number];
type DiamondOrder = Bootstrap["diamond_orders"][number];
type Lang = "my" | "en";

const HEROES = [hero1, hero2, hero3];
const HERO_ALT = [
  "ခရမ်းရောင် လခြမ်းအောက်တွင် ခရမ်းရောင် စွမ်းအင်ဓားများ ကိုင်ဆောင်ထားသည့် ငွေဆံပင် hero banner",
  "သွေးရောင် လခြမ်းအောက်တွင် အနီရောင် သံချပ်ဝတ် သရဖူဆောင်း hero banner",
  "နန်းတော်ရှေ့တွင် တည်ရှိသည့် ရွှေဖလား banner",
];
/* Earned rank ladder — computed from total wins (mirrors the server's
 * rankFromWins). Original metal/gem names, NOT MLBB's official ranks. */
const RANK_TIERS: { name: string; min: number }[] = [
  { name: "Bronze", min: 0 },
  { name: "Silver", min: 5 },
  { name: "Gold", min: 15 },
  { name: "Platinum", min: 30 },
  { name: "Diamond", min: 50 },
  { name: "Ruby", min: 80 },
  { name: "Champion", min: 120 },
  { name: "Supreme", min: 180 },
];
/** Next tier above the player's current one, and wins still needed. */
function nextTier(wins: number): { name: string; needed: number; floor: number; ceil: number } | null {
  for (let i = 0; i < RANK_TIERS.length; i++) {
    const t = RANK_TIERS[i]!;
    if (wins < t.min) {
      const prev = RANK_TIERS[i - 1]!;
      return { name: t.name, needed: t.min - wins, floor: prev.min, ceil: t.min };
    }
  }
  return null;
}
const HERO_RULES: { id: string; my: string; en: string }[] = [
  { id: "fighter", my: "Fighter only", en: "Fighter only" },
  { id: "assassin", my: "Assassin only", en: "Assassin only" },
  { id: "mage", my: "Mage only", en: "Mage only" },
  { id: "marksman", my: "Marksman only", en: "Marksman only" },
  { id: "same", my: "Same Hero", en: "Same Hero" },
  { id: "any", my: "Any Hero", en: "Any Hero" },
  { id: "discuss", my: "💬 Chatbox မှာ ဆွေးနွေးမည်", en: "💬 Chatbox မှာ ဆွေးနွေးမည်" },
];
/** Removed from the pickers by the Owner's decision — kept ONLY so
 *  pre-existing challenges/matches with these hero_rule values still
 *  display a readable label instead of the raw id. */
const HERO_RULE_LEGACY_LABELS: Record<string, { my: string; en: string }> = {
  tank: { my: "Tank only", en: "Tank only" },
  support: { my: "Support only", en: "Support only" },
  random: { my: "Random Hero", en: "Random Hero" },
  same_hero: { my: "Same Hero", en: "Same Hero" },
  no_duplicate: { my: "No Duplicate Hero", en: "No Duplicate Hero" },
};
/** THE shared arena display-label mapping — every player-facing surface
 *  (wizard, board filters, challenge cards, my-lobbies, match room, home
 *  rows, tournaments, admin fee rows) renders arena names ONLY through
 *  ARENAS / arenaLabel() / arenaOptions(), so labels can never drift.
 *  Internal mode keys stay '1v1' | 'classic' | 'brawl'. */
const ARENAS: { id: "1v1" | "classic" | "brawl"; my: string; en: string }[] = [
  { id: "1v1", my: "1v1 Room", en: "1v1 Room" },
  { id: "classic", my: "Classic", en: "Classic" },
  { id: "brawl", my: "Brawl", en: "Brawl" },
];
/** Wizard art (Batch 9, slots made admin-replaceable in Batch 10) —
 *  cropped from the two images the user supplied: the mode cards from
 *  the 3-panel mode-select art (left = Brawl, center = Classic —
 *  cropped to the map region so the panel's baked-in lettering is not
 *  in the crop — right = 1VS1 swords) and the hero-rule medallions
 *  from the 2×2 role grid (TL Mage / TR Fighter / BL Assassin /
 *  BR Marksman). These baked webp assets are the DEFAULTS for the 7
 *  wizard-art slots: an Owner upload (settings wizard_art_<slot>)
 *  replaces the default everywhere the slot is used. */
const MODE_ART: Record<string, string> = {
  "1v1": mode1v1Art,
  classic: modeClassicArt,
  brawl: modeBrawlArt,
};
const ROLE_ART: Record<string, string> = {
  mage: roleMageArt,
  fighter: roleFighterArt,
  assassin: roleAssassinArt,
  marksman: roleMarksmanArt,
};
/** Wizard-art slot names (Batch 10) — the same 7 slots the server's
 *  uploadWizardArt / deleteWizardArt manage and the Admin → Content
 *  manager lists. */
const WIZARD_ART_SLOTS = [
  "mode_1v1",
  "mode_classic",
  "mode_brawl",
  "role_fighter",
  "role_assassin",
  "role_mage",
  "role_marksman",
] as const;
type WizardArtSlot = (typeof WIZARD_ART_SLOTS)[number];
const MODE_ART_SLOT: Record<string, WizardArtSlot> = {
  "1v1": "mode_1v1",
  classic: "mode_classic",
  brawl: "mode_brawl",
};
const ROLE_ART_SLOT: Record<string, WizardArtSlot> = {
  fighter: "role_fighter",
  assassin: "role_assassin",
  mage: "role_mage",
  marksman: "role_marksman",
};
/** Resolve one wizard-art slot: the Owner's uploaded image when the
 *  slot has one, else the baked default crop. */
const wizardArtSrc = (settings: Settings, slot: WizardArtSlot, fallback: string): string => {
  const up = settings[`wizard_art_${slot}` as keyof Settings] as unknown as string;
  return up ? up : fallback;
};
/** Brawl simply has NO hero restriction (Batch 10, correcting Batch
 *  9's Mage-only forcing) — the SAME shared constant the server
 *  enforces in createChallenge (BRAWL_HERO_RULE in
 *  server/src/actions.ts): the wizard auto-stamps it and skips the hero
 *  step for Brawl entirely, and the shared descriptor renders it as
 *  "Any Hero". */
const BRAWL_HERO_RULE = "any";
const AVATAR_COLORS = ["#7c3aed", "#0ea5e9", "#ec4899", "#f59e0b", "#10b981", "#ef4444", "#6366f1", "#14b8a6"];
const REPORT_REASONS = ["Cheating", "Toxic behavior", "Fake screenshot", "Intentional disconnect", "Fake account"];

const L = (lang: Lang, my: string, en: string) => (lang === "en" ? en : my);

/** H2 (2026-12-08): PRIVATE blob URLs — dispute evidence (`dispute/…`),
 *  payment proofs (`proofs/…`), report screenshots (`report-evidence/…`)
 *  and result evidence (`evidence/…`) — carry the viewer's session as
 *  query params (`?s=<session_token>&p=<player_id>`) so the blob server
 *  can authorize the fetch instead of serving them to anyone with the
 *  link. Public blobs (avatars, home/page art, slides, BGM, payment
 *  QRs) never get session params.
 *
 *  FIX (2026-12-08): blob URLs served by the runtime are
 *  `./blobs/<base64-of-key>` — the literal key never appears in the URL,
 *  so substring checks on `/dispute/` etc. NEVER matched a real URL and
 *  no token was ever appended (private images 403'd). Privacy is now
 *  detected from the DECODED key: the segment after `/blobs/` is
 *  base64-decoded and checked for a private prefix. The literal checks
 *  stay as a fallback for raw-key strings. */
function privBlobUrl(url: string): string {
  if (!url) return url;
  const PRIVATE_PREFIXES = ["dispute/", "proofs/", "report-evidence/", "evidence/"];
  let isPrivate =
    PRIVATE_PREFIXES.some((p) => url.includes(`/${p}`)) ||
    PRIVATE_PREFIXES.some((p) => url.startsWith(p));
  if (!isPrivate) {
    const marker = "/blobs/";
    const idx = url.indexOf(marker);
    if (idx >= 0) {
      const seg = url.slice(idx + marker.length).split(/[?#/]/)[0] ?? "";
      if (seg) {
        try {
          const b64 = seg.replace(/-/g, "+").replace(/_/g, "/");
          const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
          const key = atob(padded);
          if (PRIVATE_PREFIXES.some((p) => key.startsWith(p))) isPrivate = true;
        } catch { /* undecodable segment — treat as public */ }
      }
    }
  }
  if (!isPrivate) return url;
  const { token, playerId } = currentSession();
  if (!token) return url;
  const sep = url.includes("?") ? "&" : "?";
  return `${url}${sep}s=${encodeURIComponent(token)}&p=${playerId}`;
}
const heroRuleLabel = (lang: Lang, id: string) => {
  // "open" was removed as an option everywhere — legacy challenges/matches
  // stored with it show NO restriction label (empty string), never the
  // word "Open" and never a broken raw value.
  if (id === "open") return "";
  // "same:<HeroName>" renders as "Same Hero: <HeroName>".
  if (id.startsWith("same:")) {
    const name = id.slice(5).trim();
    return name ? `Same Hero: ${name}` : "Same Hero";
  }
  const r = HERO_RULES.find((x) => x.id === id) ?? HERO_RULE_LEGACY_LABELS[id];
  return r ? L(lang, r.my, r.en) : id;
};
/** Base hero-rule id for a stored value: "same:<Name>" and legacy
 *  "same_hero" both count as "same"; everything else is itself. */
const heroRuleBase = (id: string): string =>
  id.startsWith("same:") ? "same" : id === "same_hero" ? "same" : id;
/** FINAL hero-rule table by team size (user, 2026-10-28 Batch 7 B):
 *  size 1 → Fighter / Assassin / Mage / Marksman / Same Hero;
 *  sizes 2–5 → Fighter / Assassin / Mage / Marksman / Any Hero /
 *  💬 Chatbox မှာ ဆွေးနွေးမည်. One shared definition — the wizard,
 *  the favorites guard and the server's createChallenge validation all
 *  enforce exactly this table. */
const heroRulesForSize = (size: number | null): typeof HERO_RULES => {
  if (size === 1) return HERO_RULES.filter((r) => ["fighter", "assassin", "mage", "marksman", "same"].includes(r.id));
  if (size !== null && size >= 2) return HERO_RULES.filter((r) => ["fighter", "assassin", "mage", "marksman", "any", "discuss"].includes(r.id));
  return HERO_RULES;
};
const isHeroRuleValidForSize = (ruleValue: string, size: number | null): boolean => {
  if (size === null) return true;
  const base = heroRuleBase(ruleValue);
  return heroRulesForSize(size).some((r) => r.id === base);
};
/** Mirror of the server's fixed-set picker (mode × team size) — used for
 *  the read-only rules preview in the create wizard. The server stamps the
 *  same set onto the challenge, so this preview can never drift from what
 *  is actually stored. */
function fixedRulesFor(settings: Settings, arena: string, teamSize: number): string[] {
  const sets = settings.fixed_rules;
  if (!sets) return [];
  if (arena === "brawl") return sets.brawl;
  if (arena === "1v1") return sets.mode_1v1;
  if (teamSize <= 1) return sets.classic_1;
  // The server exposes classic_2..5 ALREADY RESOLVED (per-size key →
  // grouped fallback) in settings.fixed_rules — the wizard preview just
  // picks the per-size set, exactly like the server's fixedRulesFor.
  // The grouped fallback below only guards against an older payload.
  const per = (sets as unknown as Record<string, string[]>)[`classic_${teamSize}`];
  if (per) return per;
  if (teamSize <= 3) return sets.classic_2_3;
  return sets.classic_4_5;
}

type FixedRuleSetId = "classic_1" | "classic_2" | "classic_3" | "classic_4" | "classic_5" | "brawl" | "mode_1v1";
/** The SEVEN fixed rule sets — one per allowed (mode × size) combo —
 *  with their settings keys; drives the per-set editors in Admin
 *  Content. Each editor shows the server's RESOLVED set (per-size key,
 *  falling back to the grouped classic_2_3 / classic_4_5 sets until the
 *  Owner saves that size's own key) and saving writes ONLY that
 *  combo's per-size key. Arena names come from the shared ARENAS labels. */
const FIXED_RULE_SECTIONS: { id: FixedRuleSetId; key: string; icon: string; my: string; en: string }[] = [
  { id: "mode_1v1", key: "rules_1v1", icon: "⚔️", my: "1v1 Room စည်းကမ်း", en: "1v1 Room rules" },
  { id: "brawl", key: "rules_brawl", icon: "🔥", my: "Brawl စည်းကမ်း", en: "Brawl rules" },
  { id: "classic_1", key: "rules_classic_1", icon: "🏟️", my: "Classic 1v1 စည်းကမ်း", en: "Classic 1v1 rules" },
  { id: "classic_2", key: "rules_classic_2", icon: "🏟️", my: "Classic 2v2 စည်းကမ်း", en: "Classic 2v2 rules" },
  { id: "classic_3", key: "rules_classic_3", icon: "🏟️", my: "Classic 3v3 စည်းကမ်း", en: "Classic 3v3 rules" },
  { id: "classic_4", key: "rules_classic_4", icon: "🏟️", my: "Classic 4v4 စည်းကမ်း", en: "Classic 4v4 rules" },
  { id: "classic_5", key: "rules_classic_5", icon: "🏟️", my: "Classic 5v5 စည်းကမ်း", en: "Classic 5v5 rules" },
];
const arenaLabel = (lang: Lang, id: string) =>
  ARENAS.find((a) => a.id === id)?.[lang === "en" ? "en" : "my"] ?? id;

/** Size label for the shared match descriptor: "1v1" for solo, "NvsN"
 *  for team sizes ("2vs2", "3vs3", …). */
const sizeLabel = (n: number) => (n === 1 ? "1v1" : `${n}vs${n}`);
/** THE shared match descriptor — "<size> · <Arena> · <Hero role>",
 *  built ONLY here from the shared arena / hero-rule label maps. Board
 *  challenge cards, my-lobbies cards, the Home active-match rows and
 *  the match-room header all render this exact string as their
 *  headline, so the format can never drift between surfaces. */
const matchDescriptor = (
  lang: Lang,
  x: { team_size: number; arena: string; hero_rule: string },
) =>
  [sizeLabel(x.team_size), arenaLabel(lang, x.arena), heroRuleLabel(lang, x.hero_rule)]
    .filter(Boolean)
    .join(" · ");

/** Feature batch (item 2): the hero-role PHOTO shown wherever a hero
 *  role is displayed — board cards, my-lobbies, match room, spectator
 *  view, home recent rows, completed summary, history, admin. Only the
 *  four real roles have art; Same / Any / Discuss keep their existing
 *  medallion treatment (this renders nothing for them). When settings
 *  are passed, an Owner-uploaded wizard role art replaces the bundled
 *  default, exactly like the wizard picker. */
function RoleArtImg({
  heroRule,
  settings,
  size = 34,
}: {
  heroRule: string;
  settings?: Settings | null;
  size?: number;
}) {
  const base = heroRuleBase(heroRule);
  const slot = ROLE_ART_SLOT[base];
  if (!slot || !ROLE_ART[base]) return null;
  const src = settings ? wizardArtSrc(settings, slot, ROLE_ART[base]) : ROLE_ART[base];
  return (
    <img
      src={src}
      alt=""
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: 10,
        objectFit: "cover",
        flexShrink: 0,
        border: "1px solid rgba(255,255,255,0.18)",
      }}
    />
  );
}

/** Feature batch (item 9): the seven admin-replaceable home art slots
 *  — header background + the six tile backgrounds. The server's
 *  uploadHomeArt / deleteHomeArt manage them; empty = bundled default. */
const HOME_ART_SLOTS = [
  "header",
  "tile_challenge",
  "tile_tournament",
  "tile_leaderboard",
  "tile_diamond",
  "tile_wallet",
  "tile_team",
] as const;
type HomeArtSlot = (typeof HOME_ART_SLOTS)[number];
const homeArtSrc = (settings: Settings, slot: HomeArtSlot, fallback: string): string => {
  const up = settings[`home_art_${slot}` as keyof Settings] as unknown as string;
  return up ? up : fallback;
};

/** Batch 31: the eight admin-replaceable page art slots — the other
 *  pages' backgrounds + banner, and the leaderboard board's background
 *  image. The server's uploadPageArt / deletePageArt manage them;
 *  empty = bundled default. */
const PAGE_ART_SLOTS = [
  "challenge_bg",
  "tournament_bg",
  "diamond_banner",
  "diamond_bg",
  "wallet_bg",
  "chat_bg",
  "leaderboard_bg",
  "leaderboard_frame_bg",
] as const;
type PageArtSlot = (typeof PAGE_ART_SLOTS)[number];
const pageArtSrc = (settings: Settings, slot: PageArtSlot, fallback: string): string => {
  const up = settings[`page_art_${slot}` as keyof Settings] as unknown as string;
  return up ? up : fallback;
};

/** Batch 31: the leaderboard board's admin-chosen frame — border color
 *  from settings.leaderboard_frame_color (#rrggbb, "" = the default
 *  frame) and background image from the leaderboard_frame_bg page-art
 *  slot ("" = no image, the default surface). Applied to the board in
 *  HomeView and in LeaderboardSection alike. */
const leaderboardFrameStyle = (settings: Settings): CSSProperties => {
  const style: CSSProperties = {};
  const color = (settings["leaderboard_frame_color" as keyof Settings] as unknown as string) ?? "";
  if (/^#[0-9a-fA-F]{6}$/.test(color)) style.borderColor = color;
  const bg = pageArtSrc(settings, "leaderboard_frame_bg", "");
  if (bg) {
    style.backgroundImage = `url(${bg})`;
    style.backgroundSize = "cover";
    style.backgroundPosition = "center";
  }
  return style;
};

/** Feature batch (item 8): VIP tier display label. The wins-based
 *  RANK_TIERS ladder is a different thing and stays untouched. */
const vipTierLabel = (lang: Lang, tier: string) =>
  tier === "elite" ? L(lang, "VIP Elite 👑", "VIP Elite 👑")
  : tier === "pro" ? L(lang, "VIP Pro ⭐", "VIP Pro ⭐")
  : L(lang, "VIP Basic", "VIP Basic");

/* ---------- Global error toast ----------
 * Any mutation that gets { ok:false, error } from the server calls
 * toastError(r.error) so the failure reason is ALWAYS visible — a fixed
 * banner at the top of the screen, dismissible, auto-hiding after ~5s.
 * The server's Myanmar error text is shown verbatim, never swallowed. */
const TOAST_EVENT = "mlbb-error-toast";
function toastError(message: string) {
  if (!message) return;
  window.dispatchEvent(new CustomEvent<string>(TOAST_EVENT, { detail: message }));
}
/** Fisher–Yates shuffle (returns a new array). */
function shuffleArr<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = a[i]!;
    a[i] = a[j]!;
    a[j] = tmp;
  }
  return a;
}
function ErrorToast() {
  const [msg, setMsg] = useState("");
  const timerRef = useRef<number | null>(null);
  useEffect(() => {
    const h = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail;
      if (!detail) return;
      setMsg(detail);
      if (timerRef.current) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setMsg(""), 5000);
    };
    window.addEventListener(TOAST_EVENT, h);
    return () => window.removeEventListener(TOAST_EVENT, h);
  }, []);
  if (!msg) return null;
  return (
    <div role="alert" className="fixed inset-x-3 top-[max(0.75rem,env(safe-area-inset-top))] z-50 mx-auto flex max-w-3xl items-start gap-2 rounded-xl border border-red-400/60 bg-[#3b0f1e]/95 p-3 shadow-[0_10px_30px_rgba(0,0,0,0.55)]">
      <span aria-hidden="true">⚠️</span>
      <p className="min-w-0 flex-1 font-semibold text-red-100">{msg}</p>
      <button type="button" aria-label="Close error message" className="neon-btn shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-red-100"
        onClick={() => { setMsg(""); if (timerRef.current) window.clearTimeout(timerRef.current); }}>
        ✕
      </button>
    </div>
  );
}

/* Render-error safety net for the match room: if anything inside throws
 * while rendering, show a recoverable panel with a Back button instead of
 * unmounting the entire app (which reads to the player as "the screen
 * just died"). Keyed by match id at the call site, so opening another
 * match starts from a clean state. */
class RoomBoundary extends Component<
  { lang: Lang; back: () => void; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }
  override componentDidCatch(): void { /* panel below is the user-facing surface */ }
  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="mx-auto w-full max-w-3xl px-3 pb-24 pt-[env(safe-area-inset-top)]">
          <div className="py-3">
            <button type="button" className={btnGhost} onClick={this.props.back}>‹ {L(this.props.lang, "ပြန်သွားရန်", "Back")}</button>
          </div>
          <div className={`${cardCls} text-center`}>
            <p className="text-[15px] font-bold text-[#fb7185]">⚠️ {L(this.props.lang, "Match room ဖွင့်ရာမှာ ပြဿနာ ဖြစ်သွားပါတယ်", "Something went wrong opening the match room")}</p>
            <p className="mt-1 text-[var(--dim)]">{L(this.props.lang, "ပြန်ထွက်ပြီး နောက်တစ်ကြိမ် ဝင်ကြည့်ပါ။ Coin နဲ့ match အခြေအနေ server မှာ အန္တရာယ်ကင်းစွာ ရှိနေပါတယ်။", "Go back and enter again. Your coins and the match state are safe on the server.")}</p>
            <button type="button" className={`${btnPrimary} glow-cyan mt-3 w-full py-2.5 text-[14px]`} onClick={this.props.back}>
              ‹ {L(this.props.lang, "ပြန်သွားရန်", "Back")}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}
function fmtClock(msLeft: number) {
  if (msLeft <= 0) return "00:00:00";
  const s = Math.floor(msLeft / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(h)}:${p(m)}:${p(sec)}`;
}
function fmtElapsed(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}
function fmtDate(isoStr: string) {
  const d = new Date(isoStr);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
/* Batch 43: the Gmail-link deadline label = the day the warning was
 * first shown (players.gmail_warn_at, via playerOut) + 7 days — the
 * same grace the server enforces before the account is gated. */
function gmailDeadlineLabel(warnIso: string) {
  const t = new Date(warnIso).getTime();
  if (Number.isNaN(t)) return "";
  return new Date(t + 7 * 24 * 3600 * 1000).toLocaleDateString([], {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}
/* Batch 39: လချုပ် (monthly summary) month helpers — the month is the
 * Asia/Yangon calendar month, mirroring the server's window math. */
const MY_MONTH_NAMES = ["ဇန်နဝါရီလ", "ဖေဖော်ဝါရီလ", "မတ်လ", "ဧပြီလ", "မေလ", "ဇွန်လ", "ဇူလိုင်လ", "ဩဂုတ်လ", "စက်တင်ဘာလ", "အောက်တိုဘာလ", "နိုဝင်ဘာလ", "ဒီဇင်ဘာလ"];
const MY_DIGITS = ["၀", "၁", "၂", "၃", "၄", "၅", "၆", "၇", "၈", "၉"];
function myDigits(n: number): string {
  return String(n).split("").map((c) => MY_DIGITS[Number(c)] ?? c).join("");
}
function yangonMonthKeyClient(nowMs: number): string {
  const d = new Date(nowMs + (6 * 60 + 30) * 60 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}
function shiftMonthKey(key: string, delta: number): string {
  const [y = 0, m = 1] = key.split("-").map(Number);
  const total = y * 12 + (m - 1) + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}`;
}
function burmeseMonthLabel(key: string): string {
  const [y = 0, m = 1] = key.split("-").map(Number);
  return `${MY_MONTH_NAMES[m - 1] ?? key} ${myDigits(y)}`;
}
/** Batch 27 (Job 3): client mirror of the server maskName — first word,
 *  first 3 chars + "***" (names of 2 chars or fewer: first char + "***").
 *  Used ONLY for the compact Home preview; the full list shows full names. */
function maskNameClient(name: string): string {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  if (!first) return "***";
  if (first.length <= 2) return `${first.charAt(0)}***`;
  return `${first.slice(0, 3)}***`;
}
/** Batch 27: decided/finished times rendered in Asia/Yangon. */
function fmtYangon(isoStr: string) {
  const d = new Date(isoStr);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString([], { timeZone: "Asia/Yangon", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function fmtAgo(isoStr: string, lang: Lang) {
  const t = new Date(isoStr).getTime();
  if (Number.isNaN(t)) return "";
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  if (mins < 1) return L(lang, "အခုနလေးတင်", "just now");
  if (mins < 60) return L(lang, `${mins} မိနစ်ခန့်က`, `${mins}m ago`);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return L(lang, `${hrs} နာရီခန့်က`, `${hrs}h ago`);
  const days = Math.floor(hrs / 24);
  return L(lang, `${days} ရက်ခန့်က`, `${days}d ago`);
}

/* ---------- small UI pieces ---------- */

function Icon({ d, className = "h-5 w-5" }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d={d} />
    </svg>
  );
}
const I = {
  home: "M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z",
  swords: "M4 4l10.5 10.5M20 4L9.5 14.5M14 3l7 7M3 14l7 7M17 14l4 4M7 17l-4 4M20 10l-3-3M10 20l-3-3",
  trophy: "M7 4h10v4a5 5 0 0 1-10 0zM7 5H4a3 3 0 0 0 3 4M17 5h3a3 3 0 0 1-3 4M12 13v3M8 20h8M12 16l-1.5 4h3z",
  wallet: "M3 7a2 2 0 0 1 2-2h13v3M3 7v10a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1H5a2 2 0 0 1-2-2zM17 14h.01",
  gem: "M6 3h12l4 6-10 13L2 9zM11 3L8 9l4 13 4-13-3-6M2 9h20",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  bell: "M6 16v-5a6 6 0 1 1 12 0v5l1.5 3.5h-15zM10 21a2.2 2.2 0 0 0 4 0",
  search: "M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM20 20l-3.8-3.8",
  copy: "M9 9h10v12H9zM5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1",
  back: "M15 5l-7 7 7 7",
  send: "M21 3L10 14M21 3l-7 18-4-7-7-4z",
  mic: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  users: "M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5M16 4.5a3.5 3.5 0 0 1 0 6.5M18.5 15c1.8.8 2.9 2.6 2.9 5",
  shield: "M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z",
  chart: "M5 20V10M11 20V4M17 20v-8M3 20h18",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  gift: "M4 11h16v9H4zM12 11v9M4 7h16v4H4zM12 7a2.5 2.5 0 1 1 2.5-2.5c0 1.5-2.5 2.5-2.5 2.5zM12 7a2.5 2.5 0 1 0-2.5-2.5C9.5 6 12 7 12 7z",
  help: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9.5A2.5 2.5 0 1 1 12 12v1.5M12 17h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5h.01",
  doc: "M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5",
  history: "M4 5v5h5M4.5 10a8 8 0 1 1-.5 4M12 8v4l3 2",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
};

/** Batch 46 (audit §4) defense-in-depth: avatar/team colours are
 *  interpolated into inline CSS, so only a strict #RRGGBB hex is ever
 *  rendered — anything else (legacy rows, tampered data) falls back to
 *  the default. The server enforces the same rule on every write. */
export function safeAvatarColor(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test((color ?? "").trim()) ? (color ?? "").trim() : "#7c3aed";
}

export function Avatar({ name, color, size = 40, imageUrl }: { name: string; color: string; size?: number; imageUrl?: string }) {
  const initials = name.trim().slice(0, 2).toUpperCase() || "?";
  if (imageUrl) {
    return <img src={imageUrl} alt={`${name} profile picture`} className="shrink-0 rounded-full object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <div
      aria-hidden="true"
      className="flex shrink-0 items-center justify-center rounded-full font-bold text-white"
      style={{ width: size, height: size, background: `linear-gradient(135deg, ${safeAvatarColor(color)}, #1e1b4b)`, fontSize: size * 0.38 }}
    >
      {initials}
    </div>
  );
}
/** Presence dot — ONE visual for the shared server definition
 *  (is_online = last seen within 2 minutes): green when online, grey
 *  when offline. Used in friends, search results, leaderboard, rooms. */
export function PresenceDot({ online, size = 9 }: { online: boolean; size?: number }) {
  return (
    <span
      role="img"
      aria-label={online ? "Online" : "Offline"}
      title={online ? "Online" : "Offline"}
      className="inline-block shrink-0 rounded-full"
      style={{
        width: size,
        height: size,
        background: online ? "#34d399" : "#5b6478",
        boxShadow: online ? "0 0 6px rgba(52,211,153,0.85)" : undefined,
      }}
    />
  );
}
export function TeamLogo({ name, color, size = 40, logoUrl }: { name: string; color: string; size?: number; logoUrl?: string }) {
  if (logoUrl) {
    return <img src={logoUrl} alt={`${name} team logo`} className="shrink-0 rounded-xl object-cover" style={{ width: size, height: size }} />;
  }
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center justify-center rounded-xl font-black text-white" style={{ width: size, height: size, background: safeAvatarColor(color), fontSize: size * 0.42 }}>
      {name.slice(0, 1).toUpperCase() || "?"}
    </span>
  );
}
/** Batch 14 (C5): contain-fit image — an uploaded photo is shown FULLY
 *  inside its frame (never cropped) over a blurred, zoomed copy of
 *  itself as the backdrop, so wide/tall uploads still fill the frame
 *  edge-to-edge without losing any of the picture. Used for slideshow,
 *  wizard art and admin previews; avatars / team logos keep their
 *  object-cover circles by design. */
export function FitImg({ src, alt, frameClassName, imgClassName = "" }: {
  src: string;
  alt: string;
  frameClassName: string;
  imgClassName?: string;
}) {
  return (
    <div className={`relative overflow-hidden ${frameClassName}`}>
      <img src={src} alt="" aria-hidden="true" className="absolute inset-0 h-full w-full scale-125 object-cover opacity-50 blur-lg" />
      <img src={src} alt={alt} className={`relative h-full w-full object-contain ${imgClassName}`} />
    </div>
  );
}

export const MAX_IMG_BYTES = 3 * 1024 * 1024;
export const ALLOWED_IMG_TYPES = ["image/jpeg", "image/png", "image/webp"];
export function validateImageFile(f: File, lang: Lang): string {
  if (!ALLOWED_IMG_TYPES.includes(f.type)) return L(lang, "ပုံ အမျိုးအစား မမှန်ပါ — JPG, PNG, WebP ပုံပဲ တင်လို့ရပါတယ်", "Only JPG, PNG or WebP images are allowed");
  if (f.size > MAX_IMG_BYTES) return L(lang, "ပုံ size ကြီးလွန်းပါတယ် — အများဆုံး 3MB အောက် ပုံပဲ တင်ပါ", "Image is too large — max 3MB");
  if (f.size === 0) return L(lang, "ပုံ file အလွတ် ဖြစ်နေပါတယ်", "Image file is empty");
  return "";
}

export const MAX_AUDIO_FILE_BYTES = 12 * 1024 * 1024;
export const ALLOWED_AUDIO_TYPES = ["audio/mpeg", "audio/ogg", "audio/mp4", "audio/x-m4a", "audio/wav", "audio/x-wav", "audio/wave"];
export const ALLOWED_AUDIO_EXTS = ["mp3", "ogg", "m4a", "wav"];
export function validateAudioFile(f: File, lang: Lang): string {
  // Some phone file pickers report an empty/generic mime, so the file
  // extension is accepted as proof of type too; the server re-checks
  // the real bytes either way.
  const ext = f.name.split(".").pop()?.toLowerCase() ?? "";
  if (!ALLOWED_AUDIO_TYPES.includes(f.type) && !ALLOWED_AUDIO_EXTS.includes(ext))
    return L(lang, "သီချင်း အမျိုးအစား မမှန်ပါ — MP3, OGG, M4A, WAV သီချင်းပဲ တင်လို့ရပါတယ်", "Only MP3, OGG, M4A or WAV audio is allowed");
  if (f.size > MAX_AUDIO_FILE_BYTES) return L(lang, "သီချင်း size ကြီးလွန်းပါတယ် — အများဆုံး 12MB အောက် သီချင်းပဲ တင်ပါ", "Audio is too large — max 12MB");
  if (f.size === 0) return L(lang, "သီချင်း file အလွတ် ဖြစ်နေပါတယ်", "Audio file is empty");
  return "";
}

function CopyBtn({ value, label }: { value: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={`${label} copy`}
      className="neon-btn inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-alt)] px-1.5 py-0.5 text-[11px] text-[#f3d27a]"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
        } catch { /* clipboard unavailable */ }
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      <Icon d={I.copy} className="h-3.5 w-3.5" />
      {done ? "ကူးပြီး ✓" : value || "—"}
    </button>
  );
}

/* Batch 21 (D): royal navy + gold shared chrome. Cards are deep-blue
   glass with a thin gold border (--border is the gold tint) plus an
   inner gold rim + soft outer shadow; primary buttons are glossy blue
   with a 1px gold border; ghost buttons are navy glass with gold text. */
const cardCls = "rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[0_0_0_1px_rgba(243,210,122,0.15),0_10px_24px_rgba(2,6,23,0.45)]";
const inputCls = "w-full rounded-lg border border-[var(--border)] bg-[#0d1734] px-2.5 py-2 text-[var(--text)] placeholder:text-[var(--dim)]";
const btnPrimary = "neon-btn glow-cyan rounded-xl border border-[#e8c766] bg-gradient-to-b from-[#2563eb] to-[#1e40af] px-3 py-2 text-[13px] font-bold text-white disabled:opacity-40";
const btnGhost = "neon-btn rounded-xl border border-[#caa12f55] bg-[#101c3f]/80 px-3 py-2 text-[13px] font-semibold text-[#f3d27a] disabled:opacity-40";
const btnDanger = "neon-btn rounded-xl border border-red-300/40 bg-[#fb4d6d] px-3 py-2 text-[13px] font-bold text-white disabled:opacity-40";

/** Batch 13: ONE shared Add-Friend control for player cards (lobby
 *  overlay creator card + match-room cards). States mirror the
 *  one-directional friendsAction model — there are no pending
 *  requests: "friend" = target is in MY list (disabled chip),
 *  "added_you" = I am in THEIR list only (add back), "none" = add.
 *  A successful add calls onChanged so the parent refetches and the
 *  state flips without a reload. */
export function FriendButton({ lang, meId, targetId, state, onChanged }: {
  lang: Lang;
  meId: number;
  targetId: number;
  state: "friend" | "added_you" | "none";
  onChanged: () => void;
}) {
  const addMut = useMutation({
    mutationFn: () => api.friendsAction({ action: "add", player_id: meId, friend_id: targetId }),
    onSuccess: (r) => {
      if (r.ok) onChanged();
      else toastError(L(lang, "သူငယ်ချင်း Add လို့ မရပါ", "Could not add friend"));
    },
    onError: () => toastError(L(lang, "သူငယ်ချင်း Add လို့ မရပါ", "Could not add friend")),
  });
  if (state === "friend") {
    return (
      <span className="inline-block rounded-full bg-emerald-400/15 px-2.5 py-1.5 text-[12px] font-bold text-emerald-300">
        ✓ {L(lang, "သူငယ်ချင်း", "Friend")}
      </span>
    );
  }
  return (
    <button type="button" className={`${btnPrimary} px-2.5 py-1.5 text-[12px]`} disabled={addMut.isPending || !meId}
      onClick={() => addMut.mutate()}>
      ➕ {state === "added_you" ? L(lang, "ပြန် Add", "Add back") : L(lang, "သူငယ်ချင်း အပ်မယ်", "Add Friend")}
    </button>
  );
}

/** Batch 13 Add.2 — ONE shared Unfriend control, used by the Friends
 *  list rows, the DM thread header and the player-summary popup. Every
 *  instance drives the EXISTING friendsAction {action:"remove"} — no
 *  parallel system. Two-step inline confirm (same pattern as the room
 *  kick): first tap arms, second confirms, so a misclick never
 *  unfriends. After a successful remove, Batch 12 semantics hold (DM
 *  history stays readable, sends are blocked) and friend-state buttons
 *  flip back to "➕ သူငယ်ချင်း အပ်မယ်" on the next poll. */
export function UnfriendButton({ lang, meId, targetId, onChanged, className }: {
  lang: Lang;
  meId: number;
  targetId: number;
  onChanged: () => void;
  className?: string;
}) {
  const [arming, setArming] = useState(false);
  const removeMut = useMutation({
    mutationFn: () => api.friendsAction({ action: "remove", player_id: meId, friend_id: targetId }),
    onSuccess: (r) => {
      if (r.ok) { setArming(false); onChanged(); }
      else toastError(L(lang, "သူငယ်ချင်း ဖြုတ်လို့ မရပါ", "Could not unfriend"));
    },
    onError: () => toastError(L(lang, "သူငယ်ချင်း ဖြုတ်လို့ မရပါ", "Could not unfriend")),
  });
  if (arming) {
    return (
      <span className="inline-flex gap-1">
        <button type="button" className={`${btnDanger} px-2.5 py-1.5 text-[12px]`} disabled={removeMut.isPending}
          onClick={() => removeMut.mutate()}>
          {L(lang, "သေချာတယ် — ဖြုတ်မည်", "Yes, unfriend")}
        </button>
        <button type="button" className={`${btnGhost} px-2.5 py-1.5 text-[12px]`} onClick={() => setArming(false)}>
          {L(lang, "မလုပ်တော့", "Keep")}
        </button>
      </span>
    );
  }
  return (
    <button type="button" className={`${btnDanger} px-2.5 py-1.5 text-[12px] ${className ?? ""}`} disabled={!meId}
      onClick={() => setArming(true)}>
      ✂️ {L(lang, "သူငယ်ချင်း ဖြုတ်မည်", "Unfriend")}
    </button>
  );
}

/** Batch 13 Add.2 — the ONE shared player-summary popup. Any surface
 *  calls openSummary(playerId) (via context) and the App shell renders
 *  this single component; the data comes from the session-gated
 *  getPlayerSummary action, whose payload is public fields only and
 *  whose rank/wins come from the same server helper as the leaderboard.
 *  Tapping your OWN avatar never opens it (call sites and the App-level
 *  opener both guard self). */
const SummaryCtx = createContext<{ openSummary: (playerId: number) => void }>({
  openSummary: () => {},
});
function useSummary() {
  return useContext(SummaryCtx);
}

/** Batch 13 Add.3 (Item 10): friend-directed 1v1 challenges start from
 *  three places — Friends-list rows, the player-summary popup and the
 *  DM thread header. All call startDirect(playerId, playerName) through
 *  this context; the App shell switches to the Challenge tab carrying
 *  the target, and ChallengeView opens its existing creation wizard in
 *  directed mode (size fixed at 1). */
const DirectCtx = createContext<{ startDirect: (playerId: number, playerName: string) => void }>({
  startDirect: () => {},
});
function useDirect() {
  return useContext(DirectCtx);
}

/** Avatar that opens the shared summary popup for OTHER players.
 *  Renders the app's plain Avatar untouched for the viewer's own entry,
 *  for id 0 (non-player rows), and when nobody is signed in. */
export function PlayerAvatar({ id, name, color, imageUrl, size = 40, meId }: {
  id: number;
  name: string;
  color: string;
  imageUrl?: string;
  size?: number;
  meId?: number | null;
}) {
  const { openSummary } = useSummary();
  const av = <Avatar name={name} color={color} size={size} imageUrl={imageUrl} />;
  if (!meId || !id || id === meId) return av;
  return (
    <button type="button" className="neon-btn shrink-0 rounded-full" style={{ width: size, height: size }}
      aria-label={`${name} — ${"Player summary"}`}
      onClick={(e) => { e.stopPropagation(); openSummary(id); }}>
      {av}
    </button>
  );
}

/** Name label that opens the shared summary popup for OTHER players —
 *  used where the name is not itself already a button. Plain text for
 *  the viewer's own entry / non-player rows / signed-out viewers. */
export function PlayerName({ id, name, meId, className }: {
  id: number;
  name: string;
  meId?: number | null;
  className?: string;
}) {
  const { openSummary } = useSummary();
  if (!meId || !id || id === meId) return <span className={className}>{name}</span>;
  return (
    <button type="button" className={`neon-btn text-left ${className ?? ""}`}
      aria-label={`${name} — ${"Player summary"}`}
      onClick={(e) => { e.stopPropagation(); openSummary(id); }}>
      {name}
    </button>
  );
}

function PlayerSummaryPopup({ lang, me, targetId, onClose, openChat, onDirectChallenge }: {
  lang: Lang;
  me: Player;
  targetId: number;
  onClose: () => void;
  openChat: (partnerId: number) => void;
  onDirectChallenge: (playerId: number, playerName: string) => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["playerSummary", me.id, targetId],
    queryFn: () => api.getPlayerSummary({ player_id: me.id, target_id: targetId }),
    refetchInterval: 8000,
  });
  const s = q.data?.summary ?? null;
  // After any friendship change, every surface that derives from the
  // friend graph refreshes on its normal poll; invalidate the shared
  // caches so the flip is immediate here too.
  const onFriendChanged = () => {
    qc.invalidateQueries({ queryKey: ["playerSummary", me.id, targetId] });
    qc.invalidateQueries({ queryKey: ["friends"] });
    qc.invalidateQueries({ queryKey: ["search"] });
    qc.invalidateQueries({ queryKey: ["challenges"] });
    qc.invalidateQueries({ queryKey: ["match"] });
    qc.invalidateQueries({ queryKey: ["dmConversations"] });
  };
  return (
    <div className="fade-enter fixed inset-0 z-[65] flex items-end justify-center bg-black/70 p-3 sm:items-center"
      role="dialog" aria-label={L(lang, "ကစားသမား အကျဉ်းချုပ်", "Player summary")}
      onClick={onClose}>
      <div className="pop-enter w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center gap-2">
          <p className="flex-1 font-extrabold">👤 {L(lang, "ကစားသမား အကျဉ်းချုပ်", "Player summary")}</p>
          <button type="button" className={btnGhost} aria-label={L(lang, "ပိတ်မယ်", "Close")} onClick={onClose}>✕</button>
        </div>
        {q.isPending ? (
          <p className="py-8 text-center text-[var(--dim)]">Loading…</p>
        ) : !s ? (
          <p className="py-8 text-center text-rose-300">{q.data?.error || L(lang, "Player မတွေ့ပါ", "Player not found")}</p>
        ) : (
          <>
            <div className="mt-3 flex items-center gap-3">
              <span className="relative shrink-0">
                <Avatar name={s.name} color={s.avatar_color} size={60} imageUrl={s.avatar_url} />
                <span className="absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-[var(--surface)]">
                  <PresenceDot online={s.is_online} size={11} />
                </span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[16px] font-extrabold">{s.name}</p>
                {s.game_name && <p className="truncate text-[12px] font-semibold text-[#f3d27a]">🎮 {s.game_name}</p>}
                <p className="text-[11px] text-[var(--dim)]">MLBB ID {s.mlbb_id || "—"} ({s.server_id || "—"})</p>
                <p className="text-[11px]">{s.is_online
                  ? <span className="font-semibold text-emerald-300">{L(lang, "Online ရှိနေပါတယ်", "Online now")}</span>
                  : <span className="text-[var(--dim)]">Offline</span>}</p>
              </div>
            </div>
            {/* Rank + wins are the headline stats — same server helper
                (rankFromWins) and the same wins count as the leaderboard. */}
            <div className="mt-3 rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-2.5 text-center">
              <p className="text-[19px] font-black" style={{ color: RANK_COLORS[s.rank] ?? "#fbbf24" }}>
                🏅 {s.rank} • 🏆 {s.wins} {L(lang, "အနိုင်", "wins")}
              </p>
            </div>
            <div className="mt-2 grid grid-cols-4 gap-2 text-center">
              {[
                { v: String(s.wins), l: L(lang, "အနိုင်", "Wins") },
                { v: String(s.losses), l: L(lang, "အရှုံး", "Losses") },
                { v: `${s.win_rate}%`, l: "Win rate" },
                { v: String(s.total_matches), l: L(lang, "စုစုပေါင်း ပွဲ", "Matches") },
              ].map((x) => (
                <div key={x.l} className="rounded-lg bg-[var(--surface-alt)] py-2">
                  <p className="font-extrabold text-[#f3d27a]">{x.v}</p>
                  <p className="text-[10px] text-[var(--dim)]">{x.l}</p>
                </div>
              ))}
            </div>
            <p className="mt-2 text-center text-[12px]">⭐ Reputation: <b>{s.reputation}</b>/100</p>
            {s.friend_state !== "self" && (
              <div className="mt-3 grid gap-2">
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <FriendButton lang={lang} meId={me.id} targetId={s.id} state={s.friend_state} onChanged={onFriendChanged} />
                  {s.friend_state === "friend" && (
                    <button type="button" className={`${btnPrimary} px-2.5 py-1.5 text-[12px]`}
                      onClick={() => { onClose(); openChat(s.id); }}>
                      💬 Chat
                    </button>
                  )}
                  {/* Batch 13 Add.3 (Item 10): directed 1v1 challenge —
                      offered exactly when the summary's friend_state is
                      "friend" (the server re-checks the friendship at
                      creation). */}
                  {s.friend_state === "friend" && (
                    <button type="button" className={`${btnGhost} px-2.5 py-1.5 text-[12px]`}
                      onClick={() => onDirectChallenge(s.id, s.name)}>
                      ⚔️ {L(lang, "1v1 ချမယ်", "Challenge 1v1")}
                    </button>
                  )}
                </div>
                {s.friend_state === "friend" && (
                  <div className="flex justify-center">
                    <UnfriendButton lang={lang} meId={me.id} targetId={s.id} onChanged={onFriendChanged} />
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ---- Themed dropdown (replaces native <select> everywhere) ---- */
type SelectOption = {
  value: string | number;
  label: string;
  icon?: string;
  color?: string;
  disabled?: boolean;
};

const HERO_RULE_META: Record<string, { icon: string; color: string }> = {
  fighter: { icon: "🗡️", color: "#fb923c" },
  mage: { icon: "🔮", color: "#a78bfa" },
  assassin: { icon: "🥷", color: "#fb7185" },
  marksman: { icon: "🎯", color: "#34d399" },
  same: { icon: "👥", color: "#fbbf24" },
  any: { icon: "🌐", color: "#38bdf8" },
  discuss: { icon: "💬", color: "#a78bfa" },
};
const ARENA_META: Record<string, { icon: string; color: string }> = {
  "1v1": { icon: "⚔️", color: "#60a5fa" },
  classic: { icon: "🏟️", color: "#a78bfa" },
  brawl: { icon: "🔥", color: "#fb923c" },
};
const RANK_COLORS: Record<string, string> = {
  Bronze: "#b45309",
  Silver: "#94a3b8",
  Gold: "#f59e0b",
  Platinum: "#2dd4bf",
  Diamond: "#38bdf8",
  Ruby: "#f43f5e",
  Champion: "#a78bfa",
  Supreme: "#fbbf24",
};
const ROLE_META: Record<string, string> = {
  player: "🎮",
  support: "🎧",
  moderator: "🛡️",
  admin: "👑",
};

const heroRuleOptions = (lang: Lang): SelectOption[] =>
  HERO_RULES.map((r) => ({
    value: r.id,
    label: L(lang, r.my, r.en),
    icon: HERO_RULE_META[r.id]?.icon,
    color: HERO_RULE_META[r.id]?.color,
  }));
const arenaOptions = (lang: Lang, size: number | null = null): SelectOption[] =>
  (size !== null && size >= 2 ? ARENAS.filter((a) => a.id === "classic") : ARENAS).map((a) => ({
    value: a.id,
    label: a[lang === "en" ? "en" : "my"],
    icon: ARENA_META[a.id]?.icon,
    color: ARENA_META[a.id]?.color,
  }));
const sizeOptions = (): SelectOption[] =>
  [1, 2, 3, 4, 5].map((n) => ({ value: n, label: `${n}v${n}` }));

/** FINAL arena ↔ size matrix (user, 2026-10-28) — the SAME coupling the
 *  server enforces in createChallenge (arenaSizeError), so no surface can
 *  offer a combo another forbids: size 1v1 → 1v1 Room + Classic + Brawl
 *  (all three); sizes 2v2–5v5 → Classic ONLY. Equivalently: 1v1 Room →
 *  [1]; Brawl → [1]; Classic → [1,2,3,4,5]. Allowed combos (7 of 15):
 *  (1v1,1), (classic,1), (brawl,1), (classic,2–5). */
const sizesForArena = (arena: string | null): number[] =>
  arena === "1v1" ? [1] : arena === "brawl" ? [1] : [1, 2, 3, 4, 5];

/** Modes offered for a picked team size (wizard step 2 + board filters):
 *  size 1 (or unpicked) → all three modes; sizes 2–5 → Classic only. */
const arenasForSize = (size: number | null) =>
  size !== null && size >= 2 ? ARENAS.filter((a) => a.id === "classic") : ARENAS;

/** "🔍 ဂိမ်းနာမည် စစ်မယ်" — looks the in-game name up from the MLBB ID +
 *  Server ID via the server's Codashop validation. On success the found
 *  name is handed to onFound (which fills the game-name field); on ANY
 *  failure it only shows a hint — typing the name manually always stays
 *  possible and is never blocked. */
function IgnLookup({ lang, mlbbId, serverId, playerId, onFound, onFail }: {
  lang: Lang;
  mlbbId: string;
  serverId: string;
  playerId: number;
  onFound: (name: string) => void;
  // Batch 14 (C3): any failure state unlocks manual game-name entry.
  onFail?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [okName, setOkName] = useState("");
  const run = async () => {
    setBusy(true);
    setNote("");
    setOkName("");
    try {
      const r = await api.lookupMlbbName({ mlbb_id: mlbbId.trim(), server_id: serverId.trim(), player_id: playerId });
      if (r.found && r.name) {
        onFound(r.name);
        setOkName(r.name);
      } else {
        onFail?.();
        if (r.reason === "invalid") {
          setNote(L(lang, "MLBB ID / Server ID အရင် မှန်အောင် ထည့်ပါ", "Enter a valid MLBB ID + Server ID first"));
        } else if (r.reason === "rate_limited") {
          setNote(L(lang, "ခဏခဏ စစ်နေပါတယ် — ခဏစောင့်ပါ၊ သို့မဟုတ် ဂိမ်းနာမည်ကို လက်နဲ့ ရိုက်ထည့်ပါ", "Too many checks — wait a bit, or type the game name manually"));
        } else if (r.reason === "not_found") {
          setNote(L(lang, "ဂိမ်းနာမည် ရှာမတွေ့ပါ — ID ပြန်စစ်ပါ၊ သို့မဟုတ် နာမည်ကို လက်နဲ့ ရိုက်ထည့်ပါ", "Game name not found — re-check the ID, or type the name manually"));
        } else {
          setNote(L(lang, "နာမည် စစ်တဲ့ service မရသေးပါ — ဂိမ်းနာမည်ကို လက်နဲ့ ရိုက်ထည့်ပါ", "Name lookup unavailable — type the game name manually"));
        }
      }
    } catch {
      onFail?.();
      setNote(L(lang, "နာမည် စစ်လို့ မရပါ — ဂိမ်းနာမည်ကို လက်နဲ့ ရိုက်ထည့်ပါ", "Lookup failed — type the game name manually"));
    }
    setBusy(false);
  };
  return (
    <div>
      <button type="button" className={btnGhost} disabled={busy} onClick={run}>
        {busy ? L(lang, "စစ်နေသည်…", "Checking…") : L(lang, "🔍 ဂိမ်းနာမည် စစ်မယ်", "🔍 Look up game name")}
      </button>
      {okName && <p className="mt-1 text-[12px] font-semibold text-emerald-300">✓ {L(lang, "တွေ့ပါပြီ", "Found")}: {okName}</p>}
      {note && <p className="mt-1 text-[11px] text-amber-300">{note}</p>}
    </div>
  );
}

/** In-app themed dropdown — drop-in replacement for native <select>.
 *  Emits the chosen option's value as a string, exactly like e.target.value did. */
function ThemedSelect({
  label,
  value,
  onChange,
  options,
  className = "",
}: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  options: SelectOption[];
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const selected = options.find((o) => String(o.value) === String(value));

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open ]);

  const toggle = () => {
    if (!open && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      const panelH = Math.min(options.length * 44 + 8, 264);
      setUp(r.bottom + panelH > window.innerHeight && r.top > panelH);
    }
    setOpen((o) => !o);
  };

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        ref={btnRef}
        type="button"
        aria-label={label}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={toggle}
        className={`${inputCls} flex items-center gap-2 text-left ${open ? "border-[#e9c767]/80" : ""}`}
      >
        {selected?.color && (
          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: selected.color }} />
        )}
        {selected?.icon && <span className="shrink-0">{selected.icon}</span>}
        <span className="min-w-0 flex-1 truncate">{selected?.label ?? ""}</span>
        <span className={`shrink-0 text-[var(--dim)] transition-transform duration-150 ${open ? "rotate-180" : ""}`}>▾</span>
      </button>
      {open && (
        <div
          role="listbox"
          aria-label={label}
          className={`absolute left-0 right-0 z-40 max-h-64 overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-1 shadow-[0_18px_40px_rgba(0,0,0,0.55)] ${up ? "bottom-full mb-1" : "top-full mt-1"}`}
        >
          {options.map((o) => {
            const isSel = String(o.value) === String(value);
            return (
              <button
                key={String(o.value)}
                type="button"
                role="option"
                aria-selected={isSel}
                disabled={o.disabled}
                onClick={() => {
                  onChange(String(o.value));
                  setOpen(false);
                }}
                className={`flex min-h-[44px] w-full items-center gap-2 rounded-xl px-2.5 text-left ${
                  o.disabled
                    ? "cursor-not-allowed opacity-40"
                    : isSel
                      ? "bg-[#e9c767]/15 text-amber-100"
                      : "hover:bg-[var(--surface-alt)]"
                }`}
              >
                {o.color && (
                  <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: o.color }} />
                )}
                {o.icon && <span className="shrink-0">{o.icon}</span>}
                <span className="min-w-0 flex-1 truncate">{o.label}</span>
                {isSel && <span className="shrink-0 font-bold text-[#f3d27a]">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <h2 className="mt-5 mb-2 text-[15px] font-extrabold tracking-wide text-[var(--text)]">{children}</h2>;
}

/* Batch 24: shared wallpaper backdrop — mirrors the Batch 23 Home
   backdrop exactly: a decorative, pointer-events-none layer anchored
   to the top of a (relative) screen root, with the art at a
   configurable opacity and the same gradient scrims fading to
   var(--bg) at the bottom and sides so text stays legible. */
function ScreenBackdrop({ src, opacity = 0.4 }: { src: string; opacity?: number }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[340px] overflow-hidden sm:h-[400px]">
      <img src={src} alt="" draggable={false} className="h-full w-full object-cover" style={{ opacity }} />
      <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-[var(--bg)]" />
      <div className="absolute inset-0 bg-gradient-to-r from-[var(--bg)]/70 via-transparent to-[var(--bg)]/70" />
    </div>
  );
}

function StatusChip({ status }: { status: string }) {
  const map: Record<string, string> = {
    open: "bg-emerald-500/20 text-emerald-300",
    matched: "bg-fuchsia-500/20 text-fuchsia-300",
    ready_check: "bg-amber-500/20 text-amber-300",
    live: "bg-red-500/20 text-red-300",
    result_pending: "bg-amber-500/20 text-amber-300",
    completed: "bg-[#e9c767]/15 text-[#f3d27a]",
    disputed: "bg-orange-500/25 text-orange-300",
    cancelled: "bg-slate-500/25 text-slate-300",
    registration: "bg-emerald-500/20 text-emerald-300",
    pending: "bg-amber-500/20 text-amber-300",
    approved: "bg-emerald-500/20 text-emerald-300",
    fulfilled: "bg-emerald-500/20 text-emerald-300",
    paid: "bg-emerald-500/20 text-emerald-300",
    rejected: "bg-red-500/25 text-red-300",
    expired: "bg-slate-500/25 text-slate-400",
    resolved: "bg-[#e9c767]/15 text-[#f3d27a]",
    answered: "bg-[#e9c767]/15 text-[#f3d27a]",
    active: "bg-emerald-500/20 text-emerald-300",
    warned: "bg-amber-500/20 text-amber-300",
    temp_banned: "bg-orange-500/25 text-orange-300",
    perm_banned: "bg-red-500/25 text-red-300",
  };
  return (
    <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${map[status] ?? "bg-slate-500/25 text-slate-300"}`}>
      {status.replace(/_/g, " ")}
    </span>
  );
}

/* ---------- Registration / profile form ---------- */

type GoogleIdApi = {
  accounts: {
    id: {
      initialize: (cfg: {
        client_id: string;
        callback: (r: { credential?: string }) => void;
      }) => void;
      renderButton: (el: HTMLElement, opts: Record<string, string>) => void;
      prompt: () => void;
    };
  };
};

/** Batch 52: shared Google Identity Services loader for all three
 *  sign-in button sites (login page, register wizard, profile link
 *  row). The GIS script renders the button itself; when it loads
 *  slowly, stalls or fails, the button div used to stay empty forever
 *  with no message (owner-reported, login-blocking). This hook:
 *  - renders immediately when window.google is already available;
 *  - when a script[data-gis] tag already exists but the library is not
 *    ready yet, waits on its load/error events instead of returning
 *    silently (the old race);
 *  - reports script load failures via onerror;
 *  - after ~8s, if no button iframe has appeared in any target
 *    container, exposes gisFailed so the caller shows the fallback
 *    message + retry button (see GisFallback);
 *  - retryGis() re-runs the load idempotently: a script tag that never
 *    produced window.google is removed and re-injected fresh, and a
 *    second tag is never injected while one exists. */
function useGisButton(opts: {
  enabled: boolean;
  clientId: string | undefined;
  containers: () => Array<HTMLElement | null>;
  render: (g: GoogleIdApi) => void;
  deps: unknown[];
}): { gisFailed: boolean; retryGis: () => void } {
  const [gisFailed, setGisFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const renderRef = useRef(opts.render);
  renderRef.current = opts.render;
  const containersRef = useRef(opts.containers);
  containersRef.current = opts.containers;
  const { enabled, clientId } = opts;
  useEffect(() => {
    if (!enabled || !clientId) return;
    let cancelled = false;
    const googleApi = () => (window as unknown as { google?: GoogleIdApi }).google;
    const renderedSomewhere = () =>
      containersRef.current().some((el) => !!el && !!el.querySelector("iframe"));
    const init = () => {
      if (cancelled) return;
      const g = googleApi();
      if (!g) return;
      renderRef.current(g);
      if (renderedSomewhere()) setGisFailed(false);
    };
    const onError = () => { if (!cancelled) setGisFailed(true); };
    let existing: HTMLScriptElement | null = null;
    if (googleApi()) {
      init();
    } else {
      existing = document.querySelector<HTMLScriptElement>("script[data-gis]");
      if (existing) {
        existing.addEventListener("load", init);
        existing.addEventListener("error", onError);
      } else {
        const sc = document.createElement("script");
        sc.src = "https://accounts.google.com/gsi/client";
        sc.async = true;
        sc.defer = true;
        sc.dataset.gis = "1";
        sc.onload = init;
        sc.onerror = onError;
        document.head.appendChild(sc);
      }
    }
    const timer = window.setTimeout(() => {
      if (!cancelled && !renderedSomewhere()) setGisFailed(true);
    }, 8000);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (existing) {
        existing.removeEventListener("load", init);
        existing.removeEventListener("error", onError);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, clientId, attempt, ...opts.deps]);
  const retryGis = () => {
    // A script tag that never produced window.google is failed or
    // stalled: drop it so the effect re-injects a fresh one. When the
    // library IS ready, keep the tag — init simply re-renders.
    if (!(window as unknown as { google?: GoogleIdApi }).google) {
      document.querySelector<HTMLScriptElement>("script[data-gis]")?.remove();
    }
    setGisFailed(false);
    setAttempt((a) => a + 1);
  };
  return { gisFailed, retryGis };
}

/** Batch 53: scriptless Google redirect login — the plain-link
 *  fallback for when the GSI library itself cannot load (owner's
 *  slow connection: Batch 52's retry re-injects the same stalling
 *  script, so the button never appears). ALWAYS visible next to the
 *  GIS button — never only after the ~8s failure timeout — so the
 *  user never has to wait for the fallback to appear. Tapping it
 *  calls googleRedirectStart, which mints a server-side single-use
 *  state+nonce and returns the Google authorization URL; the browser
 *  navigates there top-level — no Google script is involved at all.
 *  The GSI button stays as-is for fast connections; this link is
 *  the fallback, not a replacement. The return context (login /
 *  signup / link) lives in the server-side state record, never in
 *  the URL. */
type GoogleRedirectContext = "login" | "signup" | "link";
/** One-time stash for the redirect LINK flow only: the account the
 *  verified Google identity attaches to. The GSI link flow passes
 *  player_id in the same googleLogin call; the redirect flow crosses
 *  a top-level navigation, so the caller stashes it here and the
 *  landing reads + clears it once. Same-tab sessionStorage; the
 *  landing only uses it when it matches the stored session's player,
 *  so a stale stash can never link the wrong account. */
const GOOGLE_LINK_PLAYER_KEY = "mlbb-google-link-player";
/** Google "G" mark (official multicolor paths) as an inline SVG —
 *  embedded in the bundle on purpose: the redirect buttons exist
 *  precisely because external fetches stall on slow connections, so
 *  the logo must never be an external image URL. */
function GoogleGLogo() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 48 48" className="mr-2 inline-block shrink-0 align-[-4px]">
      <path fill="#FFC107" d="M43.611 20.083H42V20H24v8h11.303c-1.649 4.657-6.08 8-11.303 8-6.627 0-12-5.373-12-12s5.373-12 12-12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 12.955 4 4 12.955 4 24s8.955 20 20 20 20-8.955 20-20c0-1.341-.138-2.65-.389-3.917z" />
      <path fill="#FF3D00" d="m6.306 14.691 6.571 4.819C14.655 15.108 18.961 12 24 12c3.059 0 5.842 1.154 7.961 3.039l5.657-5.657C34.046 6.053 29.268 4 24 4 16.318 4 9.656 8.337 6.306 14.691z" />
      <path fill="#4CAF50" d="M24 44c5.166 0 9.86-1.977 13.409-5.192l-6.19-5.238A11.91 11.91 0 0 1 24 36c-5.202 0-9.619-3.317-11.283-7.946l-6.522 5.025C9.505 39.556 16.227 44 24 44z" />
      <path fill="#1976D2" d="M43.611 20.083H42V20H24v8h11.303a12.04 12.04 0 0 1-4.087 5.571l.003-.002 6.19 5.238C36.971 39.205 44 34 44 24c0-1.341-.138-2.65-.389-3.917z" />
    </svg>
  );
}
function GoogleRedirectLink({ lang, context, playerId }: {
  lang: Lang;
  context: GoogleRedirectContext;
  playerId?: number;
}) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div className="mt-2 text-center">
      <button type="button" className={btnGhost} disabled={busy}
        onClick={async () => {
          setErr("");
          setBusy(true);
          try {
            // The link stash is written only for the link flow and
            // cleared for login/signup starts, so a stale stash from
            // an abandoned link attempt can never leak into a later
            // login.
            try {
              if (context === "link" && playerId) sessionStorage.setItem(GOOGLE_LINK_PLAYER_KEY, String(playerId));
              else sessionStorage.removeItem(GOOGLE_LINK_PLAYER_KEY);
            } catch { /* storage unavailable — landing falls back to player_id 0 */ }
            const r = await api.googleRedirectStart({ context });
            if (r.ok && r.url) window.location.href = r.url;
            else setErr(r.error || "Google login မအောင်မြင်ပါ");
          } catch {
            setErr("Google server error — ပြန်ကြိုးစားပါ");
          }
          setBusy(false);
        }}>
        <GoogleGLogo />{busy ? L(lang, "Google သို့ သွားနေပါတယ်…", "Going to Google…") : "Google နဲ့ ဝင်မယ်"}
      </button>
      {err && <p className="mt-1 text-[#fb7185]">{err}</p>}
    </div>
  );
}

/** Batch 52: shown when the Google button has not rendered (~8s
 *  timeout or a script error) — a slow connection must never leave
 *  blank space where the sign-in button belongs. */
function GisFallback({ lang, onRetry, context }: { lang: Lang; onRetry: () => void; context: GoogleRedirectContext }) {
  return (
    <div className="mt-2 text-center">
      <p className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-[12px] text-amber-200">
        {L(lang, "Google ခလုတ် တက်မလာဘူး — အင်တာနက် နှေးနေလို့ ဖြစ်နိုင်တယ်", "The Google button didn't load — your internet may be slow")}
      </p>
      <button type="button" className={`${btnGhost} mt-2`} onClick={onRetry}>
        {L(lang, "🔄 ပြန်ကြိုးစားပါ", "🔄 Try again")}
      </button>
      {/* Batch 53: the scriptless way in, right where the failed
          button leaves the user stranded — no second 8s wait. */}
      <GoogleRedirectLink lang={lang} context={context} />
    </div>
  );
}

function RegisterForm({ lang, settings, onDone, gateMode, initialPendingGoogle }: {
  lang: Lang;
  settings?: Settings;
  onDone: (p: Player, isNew?: boolean) => void;
  // Batch 38: gateMode renders this form as the gated SIGNUP page —
  // the two-step wizard only (MLBB page, then the separate Google
  // page); the plain form and the returning-user shortcut are hidden
  // because the landing carries its own Login entry. The plain form
  // still appears in gateMode when Google sign-in is not configured
  // at all, so signup never dead-ends.
  gateMode?: boolean;
  // Batch 38: a Google identity verified on the gate's Login page that
  // turned out to be a NEW account — held exactly like the wizard's
  // own shortcut identity, so signup continues at wizard step 1.
  initialPendingGoogle?: { token: string; name: string; email: string } | null;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("");
  const [mlbbId, setMlbbId] = useState("");
  const [serverId, setServerId] = useState("");
  const [gameName, setGameName] = useState("");
  const [refCode, setRefCode] = useState("");
  const [color, setColor] = useState(AVATAR_COLORS[0]!);
  const [agree, setAgree] = useState(false);
  const [err, setErr] = useState("");
  // Batch 14 (C3): a successful IGN lookup locks the game-name field.
  const [nameLocked, setNameLocked] = useState(false);
  // Batch 14 (C1): googleLogin answered needs_profile — swap the form
  // area to the Google completion form with the one-time pending token.
  // Signup reorder (2026-12-08): the completion may carry the wizard's
  // confirmed MLBB pair (pair) so the completion form opens pre-filled
  // with the verified IDs + the authoritative looked-up game name.
  const [pendingCompletion, setPendingCompletion] = useState<{
    token: string; name: string; email: string;
    pair?: { mlbbId: string; serverId: string; gameName: string; verified: boolean };
  } | null>(null);
  // Signup reorder wizard (Google signup path ONLY — the plain
  // registerPlayer form below is unchanged): step 1 verifies the MLBB
  // ID + Server ID pair and the player confirms the looked-up game name
  // BEFORE any Google sign-in is offered for signup; step 2 shows the
  // Google button. wPair = the confirmed pair; pendingGoogle = a Google
  // identity verified via the returning-user shortcut that turned out
  // to be a NEW account — it is held until step 1 is confirmed, then
  // the completion form opens directly (no second Google tap).
  const [wStep, setWStep] = useState<1 | 2>(1);
  const [wMlbbId, setWMlbbId] = useState("");
  const [wServerId, setWServerId] = useState("");
  const [wCheck, setWCheck] = useState<
    | { state: "idle" }
    | { state: "checking" }
    | { state: "found"; name: string }
    | { state: "not_found" }
    | { state: "unavailable" }
    | { state: "invalid" }
  >({ state: "idle" });
  const [wPair, setWPair] = useState<{ mlbbId: string; serverId: string; gameName: string; verified: boolean } | null>(null);
  const [pendingGoogle, setPendingGoogle] = useState<{ token: string; name: string; email: string } | null>(initialPendingGoogle ?? null);
  const [showShortcut, setShowShortcut] = useState(false);
  const gBtnRef = useRef<HTMLDivElement | null>(null);
  const gBtnRef2 = useRef<HTMLDivElement | null>(null);
  const googleReady = !!(settings?.google_effective_enabled && settings?.google_effective_client_id);
  const googlePending = !!settings && settings.google_setup_state === "pending" && !settings.google_enabled;
  const googleMut = useMutation({
    mutationFn: (token: string) => api.googleLogin({ id_token: token, player_id: 0 }),
    onSuccess: (r) => {
      if (r.ok && r.player) { storeSession(r.session_token, r.player.id); qc.invalidateQueries(); onDone(r.player, false); }
      else if (r.needs_profile) {
        // A brand-new Google identity. With the wizard pair already
        // confirmed, go straight to the completion form pre-filled with
        // it; otherwise hold the verified identity and send the player
        // through wizard step 1 first — a new account is never created
        // before the MLBB pair is checked and confirmed.
        const pg = { token: r.google_pending_token, name: r.google_name, email: r.google_email };
        if (wPair) setPendingCompletion({ ...pg, pair: wPair });
        else {
          setPendingGoogle(pg);
          setWStep(1);
          setWCheck({ state: "idle" });
          setErr("");
        }
      }
      else setErr(r.error || "Google login မအောင်မြင်ပါ");
    },
    onError: () => setErr("Google login server error — ပြန်ကြိုးစားပါ"),
  });
  // Wizard step 1 helpers. The lookup mirrors the Batch 33 signup
  // rules exactly: found → the player confirms the name; not_found →
  // blocked with the same Burmese wording registerPlayer /
  // completeGoogleProfile use; lookup unavailable (service down /
  // throttled) → fail open — the player may continue unverified and
  // the admin grace audit flags the account later.
  const wIdsValid = /^\d{5,12}$/.test(wMlbbId.trim()) && /^\d{3,8}$/.test(wServerId.trim());
  const runWizardLookup = async () => {
    if (!wIdsValid) { setWCheck({ state: "invalid" }); return; }
    setWCheck({ state: "checking" });
    try {
      const r = await api.lookupMlbbName({ mlbb_id: wMlbbId.trim(), server_id: wServerId.trim(), player_id: 0 });
      if (r.found && r.name) setWCheck({ state: "found", name: r.name });
      else if (r.reason === "not_found") setWCheck({ state: "not_found" });
      else if (r.reason === "invalid") setWCheck({ state: "invalid" });
      else setWCheck({ state: "unavailable" });
    } catch {
      setWCheck({ state: "unavailable" });
    }
  };
  const advanceWithPair = (pair: { mlbbId: string; serverId: string; gameName: string; verified: boolean }) => {
    setWPair(pair);
    if (pendingGoogle) setPendingCompletion({ ...pendingGoogle, pair });
    else setWStep(2);
  };
  const confirmWizardFound = () => {
    if (wCheck.state !== "found") return;
    advanceWithPair({ mlbbId: wMlbbId.trim(), serverId: wServerId.trim(), gameName: wCheck.name, verified: true });
  };
  const continueWizardUnverified = () => {
    advanceWithPair({ mlbbId: wMlbbId.trim(), serverId: wServerId.trim(), gameName: "", verified: false });
  };
  const backToWizardStep1 = () => {
    setWPair(null);
    setWStep(1);
    setWCheck({ state: "idle" });
  };
  // Batch 52: GIS loading (race fix, error + 8s fallback, retry) is
  // shared via useGisButton; the render params below are unchanged.
  const { gisFailed, retryGis } = useGisButton({
    enabled: googleReady,
    clientId: settings?.google_effective_client_id,
    containers: () => [gBtnRef.current, gBtnRef2.current],
    render: (g) => {
      g.accounts.id.initialize({
        client_id: settings?.google_effective_client_id ?? "",
        callback: (resp) => {
          if (!resp.credential) return;
          googleMut.mutate(resp.credential);
        },
      });
      // The GIS button lives in wizard step 2; the returning-user
      // shortcut in step 1 gets its own rendered button. Render into
      // whichever containers are mounted right now.
      if (gBtnRef.current)
        g.accounts.id.renderButton(gBtnRef.current, { theme: "filled_blue", size: "large", text: "continue_with", width: "300" });
      if (gBtnRef2.current)
        g.accounts.id.renderButton(gBtnRef2.current, { theme: "filled_blue", size: "large", text: "signin_with", width: "300" });
    },
    deps: [wStep, showShortcut],
  });
  // MLBB ID + Server ID are REQUIRED (Batch 6) — same plausibility rule
  // the server enforces, checked here first for an instant message.
  const idsValid = /^\d{5,12}$/.test(mlbbId.trim()) && /^\d{3,8}$/.test(serverId.trim());
  const mut = useMutation({
    mutationFn: () =>
      api.registerPlayer({
        name, mlbb_id: mlbbId, server_id: serverId, game_name: gameName, rank: "Bronze",
        referral_code: refCode, avatar_color: color,
      }),
    onSuccess: (r) => {
      if (r.ok && r.player) {
        storeSession(r.session_token, r.player.id);
        qc.invalidateQueries();
        onDone(r.player, true);
      } else setErr(r.error || "မအောင်မြင်ပါ");
    },
    onError: () => setErr("Server error — ပြန်ကြိုးစားပါ"),
  });
  if (pendingCompletion) {
    return (
      <GoogleCompleteForm lang={lang} settings={settings} onDone={(p) => onDone(p, true)}
        pendingToken={pendingCompletion.token} googleName={pendingCompletion.name} googleEmail={pendingCompletion.email}
        initialMlbbId={pendingCompletion.pair?.mlbbId} initialServerId={pendingCompletion.pair?.serverId}
        initialGameName={pendingCompletion.pair?.gameName} initialNameLocked={pendingCompletion.pair?.verified ?? false} />
    );
  }
  return (
    <>
    <div className={cardCls}>
      <h2 className="text-[15px] font-extrabold">{L(lang, "အကောင့် ဖွင့်ရန်", "Create account")}</h2>
      <p className="mt-1 text-[var(--dim)]">
        {L(lang, "အရင် MLBB ID + Server ID ထည့်ပြီး ဂိမ်းနာမည် စစ်ပါ — မှန်ပြီဆိုမှ နောက်စာမျက်နှာမှာ Google အကောင့်နဲ့ ချိတ်ပါ။ Referral code ရှိရင် Google ချိတ်ပြီးနောက် တစ်ကြိမ်ပဲ ထည့်နိုင်ပါတယ် — နောက် ပြောင်းလို့ မရပါ။", "First enter your MLBB ID + Server ID and verify your game name — then link your Google account on the next step. A referral code can be linked once, at signup only.")}
      </p>
      {googleReady ? (
        <div className="mt-3">
          {/* Signup reorder (2026-12-08): MLBB verification FIRST,
              Google linking SECOND — the two identities are bound at
              signup so no Google-linked-but-MLBB-unverified account
              can be created. Returning users keep the direct Google
              sign-in shortcut below (googleLogin signs them straight
              in; only a NEW identity is routed through step 1). */}
          <div className="mb-2 flex items-center justify-center gap-2 text-center text-[12px] font-bold">
            <span className={wStep === 1 ? "text-[#f3d27a]" : "text-[var(--dim)]"}>{L(lang, "အဆင့် ၁ · MLBB စစ်မယ်", "Step 1 · Verify MLBB")}</span>
            <span className="text-[var(--dim)]">→</span>
            <span className={wStep === 2 ? "text-[#f3d27a]" : "text-[var(--dim)]"}>{L(lang, "အဆင့် ၂ · Google ချိတ်မယ်", "Step 2 · Link Google")}</span>
          </div>
          {wStep === 1 ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3">
              <p className="text-center text-[14px] font-extrabold">{L(lang, "အရင် MLBB ID + Server ID ထည့်ပါ", "Enter your MLBB ID + Server ID first")}</p>
              {pendingGoogle && (
                <p className="mt-2 rounded-lg border border-emerald-400/40 bg-emerald-400/10 p-2 text-center text-[12px] text-emerald-200">
                  ✓ {L(lang, "Google အကောင့် စစ်ပြီးပါပြီ — အကောင့်သစ် ဖြစ်နေလို့ အရင် MLBB ID + Server ID စစ်ပြီး အတည်ပြုပါ၊ ပြီးရင် Profile ဆက်ဆောက်ပါမယ်။", "Your Google account is verified — since this is a new account, verify and confirm your MLBB ID + Server ID first, then finish your profile.")}
                </p>
              )}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[var(--dim)]">MLBB ID *</span>
                  <input {...FIELDS.lookupMlbbName.mlbb_id} aria-label="MLBB ID" inputMode="numeric" className={inputCls} value={wMlbbId} onChange={(e) => { setWMlbbId(e.target.value); setWCheck({ state: "idle" }); }} placeholder="12345678" />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">Server ID *</span>
                  <input {...FIELDS.lookupMlbbName.server_id} aria-label="Server ID" inputMode="numeric" className={inputCls} value={wServerId} onChange={(e) => { setWServerId(e.target.value); setWCheck({ state: "idle" }); }} placeholder="2345" />
                </label>
              </div>
              {(wMlbbId.trim() !== "" || wServerId.trim() !== "") && !wIdsValid && (
                <p className="mt-1 text-[11px] font-semibold text-[#fb7185]">
                  ⚠️ {L(lang, "MLBB ID (ဂဏန်း ၅–၁၂ လုံး) နဲ့ Server ID (ဂဏန်း ၃–၈ လုံး) အမှန် ထည့်ပါ — စာလုံး မရပါ", "Enter a real MLBB ID (5–12 digits) and Server ID (3–8 digits) — no letters")}
                </p>
              )}
              {wCheck.state === "invalid" && (
                <p className="mt-1 text-[11px] font-semibold text-[#fb7185]">⚠️ {L(lang, "MLBB ID / Server ID အရင် မှန်အောင် ထည့်ပါ", "Enter a valid MLBB ID + Server ID first")}</p>
              )}
              {wCheck.state === "found" ? (
                <div className="mt-2 rounded-xl border border-emerald-400/40 bg-emerald-400/10 p-3 text-center">
                  <p className="text-[13px] text-emerald-200">✓ {L(lang, "တွေ့ပါပြီ — ဂိမ်းနာမည်", "Found — game name")}</p>
                  <p className="mt-1 text-[17px] font-extrabold text-emerald-100">{wCheck.name}</p>
                  <p className="mt-1 text-[12px] text-emerald-200/80">{L(lang, "ဒါ သင့်ရဲ့ ဂိမ်းနာမည် မှန်ပါသလား?", "Is this your game name?")}</p>
                  <div className="mt-2 grid gap-2">
                    <button type="button" className={btnPrimary} onClick={confirmWizardFound}>
                      {L(lang, "ဟုတ်တယ်, ကျွန်တော့်နာမည်ပါ", "Yes, that's my name")}
                    </button>
                    <button type="button" className={btnGhost} onClick={() => setWCheck({ state: "idle" })}>
                      {L(lang, "မဟုတ်ဘူး, ပြန်ပြင်မယ်", "No, I'll fix my IDs")}
                    </button>
                  </div>
                </div>
              ) : wCheck.state === "not_found" ? (
                <div className="mt-2">
                  <p className="rounded-lg border border-red-400/40 bg-red-400/10 p-2 text-center text-[12px] font-semibold text-red-200">
                    {L(lang, "MLBB ID / Server ID မရှိပါ — MLBB app ထဲမှာ စစ်ပြီး မှန်တဲ့ ID နဲ့ Server ID ထည့်ပါ (ဒီ MLBB အကောင့် မရှိပါ)", "This MLBB ID / Server ID does not exist — check in the MLBB app and enter the correct ID and Server ID")}
                  </p>
                  <button type="button" className={`${btnGhost} mt-2 w-full`} onClick={runWizardLookup}>
                    {L(lang, "🔍 ပြန်စစ်မယ်", "🔍 Check again")}
                  </button>
                </div>
              ) : wCheck.state === "unavailable" ? (
                <div className="mt-2">
                  <p className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-center text-[12px] text-amber-200">
                    {L(lang, "နာမည် စစ်တဲ့ service အခု မရသေးပါ — ဆက်သွားလို့ ရပါတယ် (အကောင့်ကို စစ်ပြီးသား မဟုတ်သေးဘူးလို့ မှတ်ထားပြီး နောက်မှ ပြန်စစ်ပါမယ်)", "The name-check service is unavailable right now — you can continue (your account will be marked unverified and re-checked later)")}
                  </p>
                  <div className="mt-2 grid gap-2">
                    <button type="button" className={btnGhost} onClick={runWizardLookup}>
                      {L(lang, "🔍 ပြန်စစ်မယ်", "🔍 Check again")}
                    </button>
                    <button type="button" className={btnPrimary} disabled={!wIdsValid} onClick={continueWizardUnverified}>
                      {L(lang, "စစ်မရပေမယ့် ဆက်သွားမယ်", "Continue anyway")}
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className={`${btnPrimary} mt-2 w-full`} disabled={!wIdsValid || wCheck.state === "checking"} onClick={runWizardLookup}>
                  {wCheck.state === "checking" ? L(lang, "စစ်နေသည်…", "Checking…") : L(lang, "🔍 ဂိမ်းနာမည် စစ်မယ်", "🔍 Check game name")}
                </button>
              )}
              {!gateMode && (
              <div className="mt-3 border-t border-[var(--border)] pt-2 text-center">
                <button type="button" className="text-[12px] font-semibold text-[#f3d27a] underline" onClick={() => setShowShortcut((s) => !s)}>
                  {L(lang, "အကောင့်ရှိပြီးသားလား? Google နဲ့ တန်းဝင်မယ်", "Already have an account? Sign in with Google directly")}
                </button>
                {showShortcut && (
                  <>
                    <div ref={gBtnRef2} className="mt-2 flex justify-center" aria-label="Google login" />
                    {gisFailed && <GisFallback lang={lang} onRetry={retryGis} context="login" />}
                    {/* Batch 53: scriptless redirect login — always visible, so a returning user never waits ~8s for the GSI fallback. */}
                    <GoogleRedirectLink lang={lang} context="login" />
                  </>
                )}
              </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-3">
              <p className="text-center text-[14px] font-extrabold">{L(lang, "အခု Google အကောင့်နဲ့ ချိတ်ပါ", "Now link your Google account")}</p>
              <p className="mt-1 text-center text-[12px] text-[var(--dim)]">
                MLBB ID <b className="text-[var(--text)]">{wPair?.mlbbId}</b> · Server ID <b className="text-[var(--text)]">{wPair?.serverId}</b>
                {wPair?.verified
                  ? <> · 🎮 <b className="text-emerald-300">{wPair.gameName}</b> ✓</>
                  : <> · <span className="text-amber-300">{L(lang, "နာမည် စစ်မရသေးပါ (နောက်မှ ပြန်စစ်ပါမယ်)", "Name not verified yet (will be re-checked later)")}</span></>}
              </p>
              <div ref={gBtnRef} className="mt-2 flex justify-center" aria-label="Google login" />
              {gisFailed && <GisFallback lang={lang} onRetry={retryGis} context="signup" />}
              {/* Batch 53: scriptless redirect login — always visible, so signup never waits ~8s for the GSI fallback. */}
              <GoogleRedirectLink lang={lang} context="signup" />
              <button type="button" className="mt-2 w-full text-center text-[12px] font-semibold text-[#f3d27a] underline" onClick={backToWizardStep1}>
                ← {L(lang, "မဟုတ်ဘူး, ပြန်ပြင်မယ်", "No, I'll fix my IDs")}
              </button>
            </div>
          )}
          {googleMut.isPending && <p className="mt-1 text-center text-[var(--dim)]">Google နဲ့ ဝင်နေပါတယ်…</p>}
          {err && <p className="mt-1 text-center text-[#fb7185]">{err}</p>}
          {googlePending && (
            <p className="mt-1 rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-center text-[11px] text-amber-200">
              {L(lang, "⏳ Google login ကို ပြင်ဆင်နေဆဲပါ — ခဏနေ ပြန်ကြိုးစားပါ။", "Google sign-in is still being set up — please try again shortly.")}
            </p>
          )}
          {!gateMode && (
            <p className="mt-1 text-center text-[11px] text-[var(--dim)]">{L(lang, "သို့မဟုတ် အောက်က ပုံမှန် form နဲ့ ဖွင့်နိုင်ပါတယ်", "Or use the regular form below")}</p>
          )}
        </div>
      ) : (
        <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5 text-center">
          <p className="font-bold"><span className="font-extrabold text-[#ea4335]">G</span> {L(lang, "Google Login — မချိတ်ရသေး", "Google Login — not connected yet")}</p>
          <p className="mt-0.5 text-[11px] text-[var(--dim)]">{L(lang, "Google login မရသေးပါ — အောက်က ပုံမှန် အကောင့်ဖွင့်နည်းကို သုံးနိုင်ပါတယ်။", "Google login isn't available yet — you can sign up with the regular form below.")}</p>
        </div>
      )}
      {(!gateMode || !googleReady) && (
      <div className="mt-3 grid gap-2">
        <label className="block">
          <span className="text-[var(--dim)]">{L(lang, "ကစားသမား အမည်", "Player name")} *</span>
          <input {...FIELDS.registerPlayer.name} aria-label="Player name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Zaw Min" />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[var(--dim)]">MLBB ID *</span>
            <input {...FIELDS.registerPlayer.mlbb_id} aria-label="MLBB ID" inputMode="numeric" className={inputCls} value={mlbbId} onChange={(e) => { setMlbbId(e.target.value); setNameLocked(false); }} placeholder="12345678" />
          </label>
          <label className="block">
            <span className="text-[var(--dim)]">Server ID *</span>
            <input {...FIELDS.registerPlayer.server_id} aria-label="Server ID" inputMode="numeric" className={inputCls} value={serverId} onChange={(e) => { setServerId(e.target.value); setNameLocked(false); }} placeholder="2345" />
          </label>
        </div>
        {(mlbbId.trim() !== "" || serverId.trim() !== "") && !idsValid && (
          <p className="text-[11px] font-semibold text-[#fb7185]">
            ⚠️ {L(lang, "MLBB ID (ဂဏန်း ၅–၁၂ လုံး) နဲ့ Server ID (ဂဏန်း ၃–၈ လုံး) အမှန် ထည့်ပါ — စာလုံး မရပါ", "Enter a real MLBB ID (5–12 digits) and Server ID (3–8 digits) — no letters")}
          </p>
        )}
        {mlbbId.trim() === "" && serverId.trim() === "" && (
          <p className="text-[11px] text-amber-300">{L(lang, "MLBB ID + Server ID မဖြစ်မနေ ထည့်ရပါမယ် — မထည့်ရင် အကောင့် ဖွင့်လို့ မရပါ", "MLBB ID + Server ID are required — registration is not possible without them")}</p>
        )}
        <label className="block">
          <span className="text-[var(--dim)]">{L(lang, "ဂိမ်းနာမည် (In-game name)", "In-game name")}</span>
          <input {...FIELDS.registerPlayer.game_name} aria-label="Game name" className={inputCls} value={gameName} readOnly={nameLocked} onChange={(e) => setGameName(e.target.value)} placeholder={L(lang, "ဂိမ်းထဲက နာမည်", "Your in-game name")} />
        </label>
        {nameLocked && (
          <p className="text-[11px] font-semibold text-[#f3d27a]">🔒 {L(lang, "ဂိမ်းထဲက နာမည်ကို အတည်ယူထားပါတယ် (ID ပြောင်းရင် ပြန် စစ်နိုင်ပါတယ်)", "The in-game name is adopted as-is (change the ID to check again)")}</p>
        )}
        <IgnLookup lang={lang} mlbbId={mlbbId} serverId={serverId} playerId={0}
          onFound={(n) => { setGameName(n); setNameLocked(true); }} onFail={() => setNameLocked(false)} />
        <p className="rounded-lg bg-[var(--surface-alt)] p-2 text-[11px] text-[var(--dim)]">
          🏅 {L(lang, "Rank က ကိုယ်ရွေးလို့ မရပါ — အနိုင်ပွဲ အရေအတွက်ပေါ် မူတည်ပြီး Bronze ကနေ Supreme အထိ အလိုအလျောက် တက်ပါတယ်။", "Rank is earned, not chosen — it climbs automatically from Bronze to Supreme based on your wins.")}
        </p>
        <label className="block">
          <span className="text-[var(--dim)]">{L(lang, "Referral code (ရှိရင်)", "Referral code (optional)")}</span>
          <input {...FIELDS.registerPlayer.referral_code} aria-label="Referral code" className={inputCls} value={refCode} onChange={(e) => setRefCode(e.target.value)} placeholder="e.g. ZAWMIN1234" />
        </label>
        <div>
          <span className="text-[var(--dim)]">{L(lang, "Avatar အရောင်", "Avatar color")}</span>
          <div className="mt-1 flex gap-2">
            {AVATAR_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Avatar color ${c}`} onClick={() => setColor(c)}
                className={`h-8 w-8 rounded-full ${color === c ? "ring-2 ring-[#e9c767]" : ""}`} style={{ background: c }} />
            ))}
          </div>
        </div>
        <label className="flex items-start gap-2 text-[var(--dim)]">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5" />
          <span>{L(lang, `Terms & Conditions, Privacy Policy (v${settings?.terms_version ?? "1"}) နဲ့ Match Rules (v${settings?.rules_version ?? "1"}) ကို ဖတ်ပြီး သဘောတူပါတယ်။`, `I agree to the Terms & Privacy (v${settings?.terms_version ?? "1"}) and Match Rules (v${settings?.rules_version ?? "1"}).`)}</span>
        </label>
        {err && <p className="text-[#fb7185]">{err}</p>}
        <button type="button" className={btnPrimary} disabled={!name.trim() || !idsValid || !agree || mut.isPending}
          onClick={() => mut.mutate()}>
          {L(lang, "အကောင့် ဖွင့်မည်", "Create account")}
        </button>
      </div>
      )}
    </div>
    {/* Batch 30: login trust strip — directly under the sign-in card,
        visible before sign-in. Solid deep-navy backing with near-white
        text (#eef0fb on #0d1838, ~15:1 contrast) so it stays readable
        even where the card sits over the home wallpaper scrim. */}
    <p className="mt-2 rounded-xl border border-[#caa12f80] bg-[#0d1838] p-2.5 text-[12px] font-semibold leading-snug text-[#eef0fb]">
      🛡️ {L(lang, "Fight for Legendary သည် သီးခြား community platform ဖြစ်ပြီး Moonton နှင့် မသက်ဆိုင်ပါ။ သင့် Mobile Legends password ကို ကျွန်ုပ်တို့ ဘယ်တော့မှ မတောင်းပါ — ဝင်ရောက်မှုသည် Google sign-in ဖြင့်သာ ပြုလုပ်သည်။", "Fight for Legendary is an independent community platform and is not affiliated with Moonton. We never ask for your Mobile Legends password — sign-in is through Google only.")}
    </p>
    </>
  );
}

/** Batch 38: the gate's LOGIN page — Google sign-in ONLY, for
 *  returning users whose MLBB ID is already linked. A verified
 *  identity with an existing account signs straight in; a brand-new
 *  identity is handed to the signup flow (onNeedsProfile) so it still
 *  passes MLBB page 1 before any account is created. */
function GoogleLoginPage({ lang, settings, onDone, onNeedsProfile }: {
  lang: Lang;
  settings?: Settings;
  onDone: (p: Player) => void;
  onNeedsProfile: (pg: { token: string; name: string; email: string }) => void;
}) {
  const qc = useQueryClient();
  const [err, setErr] = useState("");
  const btnRef = useRef<HTMLDivElement | null>(null);
  const googleReady = !!(settings?.google_effective_enabled && settings?.google_effective_client_id);
  const googlePending = !!settings && settings.google_setup_state === "pending" && !settings.google_enabled;
  const mut = useMutation({
    mutationFn: (token: string) => api.googleLogin({ id_token: token, player_id: 0 }),
    onSuccess: (r) => {
      if (r.ok && r.player) { storeSession(r.session_token, r.player.id); qc.invalidateQueries(); onDone(r.player); }
      else if (r.needs_profile) onNeedsProfile({ token: r.google_pending_token, name: r.google_name, email: r.google_email });
      else setErr(r.error || "Google login မအောင်မြင်ပါ");
    },
    onError: () => setErr("Google login server error — ပြန်ကြိုးစားပါ"),
  });
  // Batch 52: GIS loading (race fix, error + 8s fallback, retry) is
  // shared via useGisButton; the render params below are unchanged.
  const { gisFailed, retryGis } = useGisButton({
    enabled: googleReady,
    clientId: settings?.google_effective_client_id,
    containers: () => [btnRef.current],
    render: (g) => {
      if (!btnRef.current) return;
      g.accounts.id.initialize({
        client_id: settings?.google_effective_client_id ?? "",
        callback: (resp) => {
          if (!resp.credential) return;
          mut.mutate(resp.credential);
        },
      });
      g.accounts.id.renderButton(btnRef.current, { theme: "filled_blue", size: "large", text: "signin_with", width: "300" });
    },
    deps: [],
  });
  return (
    <div className={cardCls}>
      <h2 className="text-center text-[15px] font-extrabold">{L(lang, "ဝင်ရန်", "Log in")}</h2>
      <p className="mt-1 text-center text-[var(--dim)]">
        {L(lang, "Google အကောင့်နဲ့ ဝင်ပါ — သင့် MLBB ID က ချိတ်ပြီးသားမို့ ထပ်ချိတ်စရာ မလိုပါ။", "Sign in with your Google account — your MLBB ID is already linked, no need to link it again.")}
      </p>
      {googleReady ? (
        <>
          <div ref={btnRef} className="mt-3 flex justify-center" aria-label="Google login" />
          {gisFailed && <GisFallback lang={lang} onRetry={retryGis} context="login" />}
          {/* Batch 53: scriptless redirect login — always visible, so login never waits ~8s for the GSI fallback. */}
          <GoogleRedirectLink lang={lang} context="login" />
        </>
      ) : (
        <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5 text-center">
          <p className="font-bold"><span className="font-extrabold text-[#ea4335]">G</span> {L(lang, "Google Login — မချိတ်ရသေး", "Google Login — not connected yet")}</p>
          <p className="mt-0.5 text-[11px] text-[var(--dim)]">{L(lang, "Google login မရသေးပါ — ခဏနေ ပြန်ကြိုးစားပါ။", "Google login isn't available yet — please try again shortly.")}</p>
        </div>
      )}
      {mut.isPending && <p className="mt-1 text-center text-[var(--dim)]">Google နဲ့ ဝင်နေပါတယ်…</p>}
      {err && <p className="mt-1 text-center text-[#fb7185]">{err}</p>}
      {googlePending && (
        <p className="mt-1 rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-center text-[11px] text-amber-200">
          {L(lang, "⏳ Google login ကို ပြင်ဆင်နေဆဲပါ — ခဏနေ ပြန်ကြိုးစားပါ။", "Google sign-in is still being set up — please try again shortly.")}
        </p>
      )}
    </div>
  );
}

/** Batch 53: sessionStorage key for a redirect login that verified a
 *  NEW Google identity — the gate resumes the signup wizard with
 *  this pending identity instead of dropping it across the
 *  navigation. Written by GoogleLanding, read once by GateScreen.
 *  Never in the URL, never in localStorage (a stale pending must
 *  not survive a fresh launch). */
const PENDING_GOOGLE_KEY = "mlbb-pending-google";
function readPendingGoogle(): { token: string; name: string; email: string } | null {
  try {
    const raw = sessionStorage.getItem(PENDING_GOOGLE_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(PENDING_GOOGLE_KEY);
    const v = JSON.parse(raw) as { token?: unknown; name?: unknown; email?: unknown; at?: unknown };
    if (typeof v.token !== "string" || !v.token) return null;
    // The server's pending token lives 30 min — never resume a stale one.
    if (typeof v.at === "number" && Date.now() - v.at > 30 * 60 * 1000) return null;
    return {
      token: v.token,
      name: typeof v.name === "string" ? v.name : "",
      email: typeof v.email === "string" ? v.email : "",
    };
  } catch { return null; }
}

/** Batch 53: the scriptless-redirect return page at
 *  /auth/google-landing. Google sends the browser here with the ID
 *  token + state in the URL fragment (fragments never reach the
 *  server, so the token exists only in this page's memory); this
 *  component reads them, scrubs the fragment from the address bar,
 *  and POSTs token + state to the existing googleLogin action — the
 *  same responses as the GSI flow (signed-in player, needs_profile,
 *  errors). No external scripts: this is a route of the app's own
 *  first-party bundle, and it never loads (or waits for) the GSI
 *  library. The token is never rendered or logged. On success the
 *  user returns to the app ("/" — the shell restores their saved
 *  view, e.g. Profile after a link); needs_profile stashes the
 *  pending identity in sessionStorage and the gate resumes the
 *  signup wizard with it. */
function GoogleLanding({ lang }: { lang: Lang }) {
  const qc = useQueryClient();
  const [err, setErr] = useState("");
  useEffect(() => {
    let cancelled = false;
    const fail = (msg: string) => {
      if (cancelled) return;
      setErr(msg);
    };
    try {
      const frag = new URLSearchParams(window.location.hash.replace(/^#/, ""));
      const token = frag.get("id_token") ?? "";
      const state = frag.get("state") ?? "";
      const gErr = frag.get("error") ?? "";
      // Scrub the fragment (it carries the token) from the address
      // bar and history before doing anything else.
      try { window.history.replaceState(null, "", window.location.pathname); } catch { /* ignore */ }
      if (!token) {
        fail(gErr
          ? `Google login မအောင်မြင်ပါ (${gErr}) — ပြန်ကြိုးစားပါ`
          : "Google login မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ");
        return;
      }
      // LINK MODE: the account to attach to, stashed by the link row
      // before navigating away — used only when it matches the
      // stored session's player, so a stale stash is harmless.
      let linkPlayerId = 0;
      try {
        const raw = sessionStorage.getItem(GOOGLE_LINK_PLAYER_KEY);
        sessionStorage.removeItem(GOOGLE_LINK_PLAYER_KEY);
        const sess = currentSession();
        if (raw && sess.token && sess.playerId > 0 && Number(raw) === sess.playerId) linkPlayerId = sess.playerId;
      } catch { /* storage unavailable — player_id 0 fallback */ }
      api.googleLogin({ id_token: token, player_id: linkPlayerId, state })
        .then((r) => {
          if (cancelled) return;
          if (r.ok && r.player) {
            storeSession(r.session_token, r.player.id);
            qc.invalidateQueries();
            window.location.replace("/");
          } else if (r.needs_profile) {
            try {
              sessionStorage.setItem(PENDING_GOOGLE_KEY, JSON.stringify({
                token: r.google_pending_token,
                name: r.google_name,
                email: r.google_email,
                at: Date.now(),
              }));
            } catch { /* storage unavailable — gate falls back to landing */ }
            window.location.replace("/");
          } else {
            fail(r.error || "Google login မအောင်မြင်ပါ");
          }
        })
        .catch(() => fail("Google server error — ပြန်ကြိုးစားပါ"));
    } catch {
      fail("Google login မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ");
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="min-h-screen text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-md px-4 pb-10 pt-10">
        <div className={cardCls}>
          <h2 className="text-center text-[15px] font-extrabold">{L(lang, "Google နဲ့ ဝင်နေပါတယ်", "Signing in with Google")}</h2>
          {err ? (
            <>
              <p className="mt-2 text-center text-[#fb7185]">{err}</p>
              <button type="button" className={`${btnPrimary} mt-3 w-full`} onClick={() => { window.location.href = "/"; }}>
                ← {L(lang, "အစ ပြန်သွားမယ်", "Back to start")}
              </button>
            </>
          ) : (
            <p className="mt-2 text-center text-[var(--dim)]">{L(lang, "Google login စစ်ဆေးနေပါတယ်…", "Verifying your Google sign-in…")}</p>
          )}
        </div>
      </main>
    </div>
  );
}

/** Batch 38 GATE: everything a visitor with NO session can see.
 *  Three screens and nothing else — the minimal landing (brand + one
 *  line + signup/login buttons), the two-page signup (RegisterForm in
 *  gateMode: page 1 MLBB link, page 2 Google login), and the Google-
 *  only login page for returning users. No internal content, no page
 *  art, no slideshow, no BGM — the app shell renders only once a
 *  session exists. */
function GateScreen({ lang, settings, onToggleLang, onDone }: {
  lang: Lang;
  settings?: Settings;
  onToggleLang: () => void;
  onDone: (p: Player, isNew?: boolean) => void;
}) {
  // Batch 53: a redirect login that verified a NEW Google identity
  // stashes its pending token in sessionStorage before returning to
  // "/" — resume straight into the signup wizard with it held.
  const [initialPending] = useState(readPendingGoogle);
  const [view, setView] = useState<"landing" | "signup" | "login">(initialPending ? "signup" : "landing");
  const [pendingGoogle, setPendingGoogle] = useState<{ token: string; name: string; email: string } | null>(initialPending);
  const langBtn = (
    <button type="button" aria-label="Language" className="neon-btn shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 font-bold"
      onClick={onToggleLang}>
      {lang === "my" ? "EN" : "မြန်မာ"}
    </button>
  );
  if (view === "landing") {
    return (
      <div className="flex min-h-screen flex-col text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <div className="flex justify-end px-3 py-3">{langBtn}</div>
        <div className="flex flex-1 flex-col items-center justify-center px-4 pb-16 text-center">
          <img src={appIcon} alt="Fight for Legendary" className="h-24 w-24 rounded-[26px] shadow-[0_0_0_2px_#caa12f66,0_10px_30px_rgba(2,6,23,0.55)]" draggable={false} />
          <h1 className="mt-4 text-[26px] font-extrabold leading-tight">Fight for Legendary</h1>
          <p className="mt-2 max-w-xs text-[13px] leading-relaxed text-[var(--dim)]">
            {L(lang, "MLBB challenge ပွဲတွေကို coin နဲ့ ကစားနိုင်တဲ့ platform ပါ။", "Play MLBB challenge matches with coins.")}
          </p>
          <div className="mt-7 grid w-full max-w-xs gap-2.5">
            <button type="button" className={`${btnPrimary} glow-cyan w-full py-3 text-[15px]`}
              onClick={() => { setPendingGoogle(null); setView("signup"); }}>
              📝 {L(lang, "အကောင့် ဖွင့်ရန်", "Sign up")}
            </button>
            <button type="button" className={`${btnGhost} w-full py-3 text-[15px]`}
              onClick={() => setView("login")}>
              🔑 {L(lang, "ဝင်ရန်", "Log in")}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="min-h-screen text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <main className="mx-auto w-full max-w-3xl px-3 pb-10">
        <div className="flex items-center gap-2 py-3">
          <button type="button" className={btnGhost} onClick={() => setView("landing")}>
            ‹ {L(lang, "နောက်သို့", "Back")}
          </button>
          <p className="flex-1 font-extrabold">🎮 Fight for Legendary</p>
          {langBtn}
        </div>
        {view === "signup" ? (
          <RegisterForm lang={lang} settings={settings} onDone={onDone} gateMode initialPendingGoogle={pendingGoogle} />
        ) : (
          <GoogleLoginPage lang={lang} settings={settings}
            onDone={(p) => onDone(p, false)}
            onNeedsProfile={(pg) => { setPendingGoogle(pg); setView("signup"); }} />
        )}
      </main>
    </div>
  );
}

/** Batch 14 (C1): profile completion after a Google-first sign-in.
 *  PENDING mode: googleLogin verified a brand-new Google identity and
 *  parked it behind a one-time pending token — this form collects the
 *  display name + MLBB ID + Server ID and calls completeGoogleProfile.
 *  If the pair already belongs to a form account the server answers
 *  link_required and the link panel appears (linking needs that
 *  account's live session on this device as ownership proof).
 *  PROFILE mode: a signed-in player whose mlbb_id is still empty is
 *  gated into this same form; submit goes through updateProfile. */
function GoogleCompleteForm({ lang, settings, onDone, pendingToken, googleName, googleEmail, profileMe, initialMlbbId, initialServerId, initialGameName, initialNameLocked }: {
  lang: Lang;
  settings?: Settings;
  onDone?: (p: Player) => void;
  pendingToken?: string;
  googleName?: string;
  googleEmail?: string;
  profileMe?: Player | null;
  // Signup reorder (2026-12-08): the wizard's confirmed MLBB pair —
  // pre-fills the ID fields; a verified pair also pre-fills (and locks)
  // the authoritative looked-up game name. The server still re-verifies
  // the submitted pair in completeGoogleProfile, so editing the fields
  // here can never smuggle in a pair the lookup says does not exist.
  initialMlbbId?: string;
  initialServerId?: string;
  initialGameName?: string;
  initialNameLocked?: boolean;
}) {
  const qc = useQueryClient();
  const profileMode = !!profileMe;
  const [name, setName] = useState(profileMe?.name ?? googleName ?? "");
  const [mlbbId, setMlbbId] = useState(profileMe?.mlbb_id ?? initialMlbbId ?? "");
  const [serverId, setServerId] = useState(profileMe?.server_id ?? initialServerId ?? "");
  const [gameName, setGameName] = useState(profileMe?.game_name ?? initialGameName ?? "");
  const [nameLocked, setNameLocked] = useState(profileMe?.game_name_locked ?? initialNameLocked ?? false);
  const [refCode, setRefCode] = useState("");
  const [color, setColor] = useState(profileMe?.avatar_color ?? AVATAR_COLORS[0]!);
  const [agree, setAgree] = useState(false);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [linkPlayerId, setLinkPlayerId] = useState<number | null>(null);
  const idsValid = /^\d{5,12}$/.test(mlbbId.trim()) && /^\d{3,8}$/.test(serverId.trim());
  const submitMut = useMutation({
    mutationFn: (link: { id: number; token: string } | null) =>
      api.completeGoogleProfile({
        pending_token: pendingToken ?? "",
        name, mlbb_id: mlbbId, server_id: serverId, game_name: gameName,
        referral_code: refCode, avatar_color: color,
        link_player_id: link?.id ?? 0, link_session_token: link?.token ?? "",
      }),
    onSuccess: (r) => {
      if (r.ok && r.player) {
        storeSession(r.session_token, r.player.id);
        qc.invalidateQueries();
        onDone?.(r.player);
      } else if (r.link_required) {
        setLinkPlayerId(r.link_player_id);
        setErr(r.error);
      } else setErr(r.error || "မအောင်မြင်ပါ");
    },
    onError: () => setErr("Server error — ပြန်ကြိုးစားပါ"),
  });
  const profileMut = useMutation({
    mutationFn: () =>
      api.updateProfile({
        player_id: profileMe!.id, name, mlbb_id: mlbbId, server_id: serverId,
        game_name: gameName, rank: profileMe?.rank ?? "Bronze", avatar_color: color,
      }),
    onSuccess: (r) => {
      if (r.ok) { setMsg(L(lang, "သိမ်းပြီးပါပြီ ✓", "Saved ✓")); setErr(""); qc.invalidateQueries(); }
      else setErr(r.error || L(lang, "သိမ်းလို့ မရပါ", "Could not save"));
    },
    onError: () => setErr("Server error — ပြန်ကြိုးစားပါ"),
  });
  const busy = submitMut.isPending || profileMut.isPending;
  const sess = currentSession();
  const canLinkHere = linkPlayerId !== null && sess.playerId === linkPlayerId && !!sess.token;
  return (
    <div className={cardCls}>
      <h2 className="text-[15px] font-extrabold">
        {profileMode
          ? L(lang, "Profile ပြည့်စုံအောင် ဖြည့်ပါ — MLBB ID + Server ID လိုပါတယ်", "Complete your profile — MLBB ID + Server ID are required")
          : L(lang, "Google နဲ့ ဝင်ပြီးပါပြီ — Profile ဖြည့်ပါ", "Signed in with Google — complete your profile")}
      </h2>
      {!profileMode && googleEmail && (
        <p className="mt-1 text-[12px] text-[var(--dim)]">📧 {googleEmail}</p>
      )}
      <p className="mt-1 text-[var(--dim)]">
        {L(lang, "ဂိမ်း အကောင့် တစ်ခုကို app အကောင့် တစ်ခုပဲ ဖွင့်လို့ရပါတယ် — MLBB ID + Server ID ထည့်ပါ။", "One game account can only have one app account — enter your MLBB ID + Server ID.")}
      </p>
      <div className="mt-3 grid gap-2">
        <label className="block">
          <span className="text-[var(--dim)]">{L(lang, "ကစားသမား အမည်", "Player name")} *</span>
          <input {...FIELDS.completeGoogleProfile.name} aria-label="Player name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Zaw Min" />
        </label>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[var(--dim)]">MLBB ID *</span>
            <input {...FIELDS.completeGoogleProfile.mlbb_id} aria-label="MLBB ID" inputMode="numeric" className={inputCls} value={mlbbId} onChange={(e) => { setMlbbId(e.target.value); setNameLocked(false); }} placeholder="12345678" />
          </label>
          <label className="block">
            <span className="text-[var(--dim)]">Server ID *</span>
            <input {...FIELDS.completeGoogleProfile.server_id} aria-label="Server ID" inputMode="numeric" className={inputCls} value={serverId} onChange={(e) => { setServerId(e.target.value); setNameLocked(false); }} placeholder="2345" />
          </label>
        </div>
        {(mlbbId.trim() !== "" || serverId.trim() !== "") && !idsValid && (
          <p className="text-[11px] font-semibold text-[#fb7185]">
            ⚠️ {L(lang, "MLBB ID (ဂဏန်း ၅–၁၂ လုံး) နဲ့ Server ID (ဂဏန်း ၃–၈ လုံး) အမှန် ထည့်ပါ — စာလုံး မရပါ", "Enter a real MLBB ID (5–12 digits) and Server ID (3–8 digits) — no letters")}
          </p>
        )}
        <label className="block">
          <span className="text-[var(--dim)]">{L(lang, "ဂိမ်းနာမည် (In-game name)", "In-game name")}</span>
          <input {...FIELDS.completeGoogleProfile.game_name} aria-label="Game name" className={inputCls} value={gameName} readOnly={nameLocked} onChange={(e) => setGameName(e.target.value)} placeholder={L(lang, "ဂိမ်းထဲက နာမည်", "Your in-game name")} />
        </label>
        {nameLocked && (
          <p className="text-[11px] font-semibold text-[#f3d27a]">🔒 {L(lang, "ဂိမ်းထဲက နာမည်ကို အတည်ယူထားပါတယ် (ID ပြောင်းရင် ပြန် စစ်နိုင်ပါတယ်)", "The in-game name is adopted as-is (change the ID to check again)")}</p>
        )}
        <IgnLookup lang={lang} mlbbId={mlbbId} serverId={serverId} playerId={profileMe?.id ?? 0}
          onFound={(n) => { setGameName(n); setNameLocked(true); }} onFail={() => setNameLocked(false)} />
        {!profileMode && (
          <label className="block">
            <span className="text-[var(--dim)]">{L(lang, "Referral code (ရှိရင်)", "Referral code (optional)")}</span>
            <input {...FIELDS.completeGoogleProfile.referral_code} aria-label="Referral code" className={inputCls} value={refCode} onChange={(e) => setRefCode(e.target.value)} placeholder="e.g. ZAWMIN1234" />
          </label>
        )}
        <div>
          <span className="text-[var(--dim)]">{L(lang, "Avatar အရောင်", "Avatar color")}</span>
          <div className="mt-1 flex gap-2">
            {AVATAR_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`Avatar color ${c}`} onClick={() => setColor(c)}
                className={`h-8 w-8 rounded-full ${color === c ? "ring-2 ring-[#e9c767]" : ""}`} style={{ background: c }} />
            ))}
          </div>
        </div>
        {!profileMode && (
          <label className="flex items-start gap-2 text-[var(--dim)]">
            <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-0.5" />
            <span>{L(lang, `Terms & Conditions, Privacy Policy (v${settings?.terms_version ?? "1"}) နဲ့ Match Rules (v${settings?.rules_version ?? "1"}) ကို ဖတ်ပြီး သဘောတူပါတယ်။`, `I agree to the Terms & Privacy (v${settings?.terms_version ?? "1"}) and Match Rules (v${settings?.rules_version ?? "1"}).`)}</span>
          </label>
        )}
        {err && <p className="text-[#fb7185]">{err}</p>}
        {msg && <p className="text-emerald-300">{msg}</p>}
        {linkPlayerId !== null && (
          <div className="rounded-xl border border-amber-400/40 bg-amber-400/10 p-3">
            <p className="font-bold text-amber-200">🔗 {L(lang, "ဒီ MLBB ID + Server ID အကောင့် ရှိပြီးသားပါ", "This MLBB ID + Server ID already has an account")}</p>
            <p className="mt-1 text-[12px] text-amber-100/80">
              {L(lang, "အကောင့်သစ် မဖွင့်ဘဲ ရှိပြီးသား အကောင့်နဲ့ Google ကို ချိတ်လို့ ရပါတယ် — ပိုင်ဆိုင်မှု အတည်ပြုဖို့ အဲ့အကောင့်နဲ့ ဒီ device မှာ ဝင်ထားတဲ့ session လိုပါတယ်။", "Instead of a new account you can link Google to the existing one — that needs the account's live session on this device as ownership proof.")}
            </p>
            {canLinkHere ? (
              <button type="button" className={`${btnPrimary} mt-2 w-full`} disabled={busy}
                onClick={() => submitMut.mutate({ id: linkPlayerId, token: sess.token })}>
                🔗 {L(lang, "ဒီ အကောင့်နဲ့ Google ချိတ်ပြီး ဝင်မယ်", "Link Google to this account and sign in")}
              </button>
            ) : (
              <p className="mt-2 text-[12px] text-amber-100/80">
                {L(lang, "အရင် အဲ့အကောင့်နဲ့ ဒီ device မှာ ပုံမှန် form နဲ့ ဝင်ထားပါ — ပြီးရင် ဒီကနေ ချိတ်နိုင်ပါတယ်။ သို့မဟုတ် နောက်မှ Profile ထဲကနေ Google ချိတ်နိုင်ပါတယ်။", "Sign in with that account on this device first, then link here — or link later from Profile.")}
              </p>
            )}
          </div>
        )}
        <button type="button" className={btnPrimary}
          disabled={!name.trim() || !idsValid || (!profileMode && !agree) || busy}
          onClick={() => (profileMode ? profileMut.mutate() : submitMut.mutate(null))}>
          {profileMode ? L(lang, "သိမ်းပြီး ဆက်သွားမယ်", "Save and continue") : L(lang, "Profile ဆောက်ပြီး ဝင်မယ်", "Create profile and sign in")}
        </button>
      </div>
    </div>
  );
}

/* ---------- Home ---------- */

function HomeView({
  lang, boot, me, go, openChat, openPlaying, rulesSignal, onRulesSignal,
}: {
  lang: Lang;
  boot: Bootstrap;
  me: Player | null;
  go: (tab: string, section?: string) => void;
  openChat: (partnerId: number) => void;
  // Batch 14 (C6): the "currently playing" count line opens the
  // spectator Playing view.
  openPlaying: () => void;
  // Batch 36: one-shot routing signal from the Challenge wizard's
  // rules prompt ("မဖတ်ရသေးဘူး") — when it lands, open the Rules
  // page and consume the signal so a later remount never re-opens it.
  rulesSignal?: { nonce: number } | null;
  onRulesSignal?: () => void;
}) {
  const [q, setQ] = useState("");
  // Batch 27 (Jobs 3+5): Home feed tap-through views — full payouts list
  // (last 30), full winners list (last 30) and one winner's match detail.
  const [feedView, setFeedView] = useState<"home" | "payouts" | "winners" | "rules">("home");
  const [winnerSel, setWinnerSel] = useState<number | null>(null);
  // Feature batch (item 6): the public Rules page's selected set.
  const [rulesSel, setRulesSel] = useState<FixedRuleSetId | null>(null);
  // Batch 36: consume the App shell's rules-routing signal (the
  // creation wizard's "မဖတ်ရသေးဘူး") — open the Rules page top level.
  useEffect(() => {
    if (rulesSignal) {
      onRulesSignal?.();
      setRulesSel(null);
      setFeedView("rules");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rulesSignal?.nonce]);
  // Batch 44: the auto-update's safe screen is the Home FEED itself —
  // the payouts / winners / rules sub-pages and an open winner detail
  // count as busy, so a pending update waits until the player is back
  // on the plain feed.
  useUpdateBlocker("home-subpage", feedView !== "home" || winnerSel !== null);
  const now = useNow(1000);
  // Slideshow pool (10 slots): the Owner's uploaded image per slot, else —
  // for slots 1–3 only — the baked-in hero art. Slots 4–10 join the pool
  // only once the Owner uploads one.
  const slidePool: string[] = [];
  for (let slot = 1; slot <= 10; slot++) {
    const up = boot.settings[`slide_image_${slot}` as keyof Settings] as string;
    if (up) slidePool.push(up);
    else if (slot <= 3) slidePool.push(HEROES[slot - 1]!);
  }
  const poolKey = slidePool.join("|");
  // Random rotation: a shuffled "deck" of pool indices; the front card is
  // on screen. Every ~4s the front card is discarded; when the deck runs
  // out it is reshuffled so its first card is never the one just shown
  // (no same image twice in a row when more than one exists).
  const [deck, setDeck] = useState<number[]>(() => shuffleArr(slidePool.map((_, i) => i)));
  useEffect(() => {
    setDeck(shuffleArr(slidePool.map((_, i) => i)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolKey]);
  useEffect(() => {
    if (slidePool.length <= 1) return;
    const t = setInterval(() => {
      setDeck((d) => {
        if (d.length > 1) return d.slice(1);
        const fresh = shuffleArr(slidePool.map((_, i) => i));
        if (fresh.length > 1 && fresh[0] === d[0]) {
          const tmp = fresh[0]!;
          fresh[0] = fresh[1]!;
          fresh[1] = tmp;
        }
        return fresh;
      });
    }, 4000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slidePool.length]);
  const slideIdx = deck[0] ?? 0;
  const slideSrc = slidePool[slideIdx] ?? HEROES[0]!;
  const jumpToSlide = (i: number) =>
    setDeck([i, ...shuffleArr(slidePool.map((_, j) => j).filter((j) => j !== i))]);
  const qc = useQueryClient();
  const search = useQuery({
    queryKey: ["search", q, me?.id ?? 0],
    queryFn: () => api.searchAll({ q, player_id: me?.id ?? 0 }),
    enabled: q.trim().length >= 2,
  });
  // Add Friend goes through the SAME friendsAction as the Profile friends
  // list — no parallel friendship writes. On success the search results
  // (friend_state) and the friends list both refresh.
  const addFriendMut = useMutation({
    mutationFn: (fid: number) => api.friendsAction({ action: "add", player_id: me!.id, friend_id: fid }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["search"] });
      qc.invalidateQueries({ queryKey: ["friends"] });
    },
  });
  const next = boot.next_tournament;
  const countdown = next ? new Date(next.starts_at).getTime() - now : 0;
  // Batch 21 (D): per-section gradient tints over navy, gold border
  // retained — challenge red, tournament gold, leaderboard purple,
  // Diamond blue (gem), wallet teal, team green, profile royal blue.
  const tiles: { key: string; label: string; sub: string; icon: string; tab: string; section?: string; glow: string; tint: string; art?: string }[] = [
    { key: "challenge", label: L(lang, "စိန်ခေါ်ပွဲ", "Challenge"), sub: L(lang, "ထောင် / ဝင်", "Create or Join"), icon: I.swords, tab: "challenge", glow: "text-rose-400", tint: "bg-[linear-gradient(160deg,rgba(239,68,68,0.28),rgba(16,28,63,0.92)_62%)]", art: homeArtSrc(boot.settings, "tile_challenge", tileChallengeArt) },
    { key: "hook", label: L(lang, "ချိတ်ပစ်ပွဲ", "Hook Duel"), sub: L(lang, "ကြေးပွဲ / AI လေ့ကျင့်", "Stake PvP / AI practice"), icon: I.swords, tab: "challenge", section: "hook", glow: "text-yellow-300", tint: "bg-[linear-gradient(160deg,rgba(234,179,8,0.3),rgba(16,28,63,0.92)_62%)]" },
    { key: "tournament", label: L(lang, "ပြိုင်ပွဲကြီး", "Tournament"), sub: L(lang, "ဆုကြေး အတွက်", "Compete for Rewards"), icon: I.trophy, tab: "tournament", glow: "text-amber-400", tint: "bg-[linear-gradient(160deg,rgba(233,199,103,0.3),rgba(16,28,63,0.92)_62%)]", art: homeArtSrc(boot.settings, "tile_tournament", tileTournamentArt) },
    { key: "leaderboard", label: "Leaderboard", sub: L(lang, "ထိပ်တန်း ကစားသမား", "Top Players & Teams"), icon: I.chart, tab: "more", section: "leaderboard", glow: "text-fuchsia-400", tint: "bg-[linear-gradient(160deg,rgba(168,85,247,0.28),rgba(16,28,63,0.92)_62%)]", art: homeArtSrc(boot.settings, "tile_leaderboard", tileLeaderboardArt) },
    { key: "diamond", label: L(lang, "Diamond ဆိုင်", "Diamond Shop"), sub: L(lang, "Coin နဲ့ Diamond ဝယ်", "Buy Diamonds with Coins"), icon: I.gem, tab: "diamond", glow: "text-sky-400", tint: "bg-[linear-gradient(160deg,rgba(56,150,255,0.28),rgba(16,28,63,0.92)_62%)]", art: homeArtSrc(boot.settings, "tile_diamond", tileDiamondArt) },
    { key: "wallet", label: L(lang, "ပိုက်ဆံအိတ်", "Wallet"), sub: L(lang, "Coin နဲ့ မှတ်တမ်း", "Your Coins & History"), icon: I.wallet, tab: "wallet", glow: "text-teal-300", tint: "bg-[linear-gradient(160deg,rgba(45,212,191,0.24),rgba(16,28,63,0.92)_62%)]", art: homeArtSrc(boot.settings, "tile_wallet", tileWalletArt) },
    { key: "team", label: L(lang, "အဖွဲ့", "Team"), sub: L(lang, "Squad ဖွဲ့ရန်", "Build Your Squad"), icon: I.users, tab: "more", section: "team", glow: "text-emerald-400", tint: "bg-[linear-gradient(160deg,rgba(52,211,153,0.24),rgba(16,28,63,0.92)_62%)]", art: homeArtSrc(boot.settings, "tile_team", tileTeamArt) },
    { key: "profile", label: L(lang, "ကိုယ်ရေး", "Profile"), sub: L(lang, "ကြည့် / ပြင်", "View & Edit"), icon: I.grid, tab: "more", section: "profile", glow: "text-[#f3d27a]", tint: "bg-[linear-gradient(160deg,rgba(37,99,235,0.28),rgba(16,28,63,0.92)_62%)]" },
  ];
  if (feedView === "payouts") {
    return (
      <div className="relative pb-24">
        <button type="button" className={btnGhost} onClick={() => setFeedView("home")}>‹ {L(lang, "နောက်သို့", "Back")}</button>
        <SectionTitle>💸 {L(lang, "လတ်တလော ငွေထုတ်ယူမှုများ — နောက်ဆုံး ၃၀", "Latest withdrawals — last 30")}</SectionTitle>
        {boot.recent_payouts.length === 0 ? (
          <p className="text-[var(--dim)]">{L(lang, "ငွေထုတ်ယူမှု မရှိသေးပါ", "No withdrawals yet")}</p>
        ) : (
          <div className={`${cardCls} divide-y divide-[var(--border)]`}>
            {boot.recent_payouts.map((po, i) => (
              <div key={i} className="flex items-center gap-2 py-2">
                <Avatar name={po.name} color="#7c3aed" size={34} imageUrl={po.avatar} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{po.name}</p>
                  <p className="text-[11px] text-[var(--dim)]">{fmtYangon(po.decided_at)}</p>
                </div>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${po.method === "wave" ? "bg-sky-400/20 text-sky-300" : "bg-amber-400/20 text-amber-300"}`}>
                  {po.method === "wave" ? "Wave" : "KPay"}
                </span>
                <p className="shrink-0 font-bold text-emerald-300">{po.amount_kyat.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }
  if (feedView === "winners" || winnerSel !== null) {
    const sel = winnerSel !== null ? boot.recent_winners[winnerSel] : undefined;
    if (sel) {
      return (
        <div className="relative pb-24">
          <button type="button" className={btnGhost} onClick={() => { setWinnerSel(null); setFeedView("winners"); }}>‹ {L(lang, "နောက်သို့", "Back")}</button>
          <SectionTitle>🏆 {L(lang, "အနိုင်ရ ပွဲ အသေးစိတ်", "Winning match detail")}</SectionTitle>
          <div className={cardCls}>
            <div className="flex items-center gap-2">
              <RoleArtImg heroRule={sel.hero_rule} settings={boot.settings} size={36} />
              <p className="font-bold">{matchDescriptor(lang, sel)}</p>
            </div>
            <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "ကြေး", "Stake")}: {sel.stake.toLocaleString()} 🪙 • {L(lang, "ရရှိငွေ", "Won")}: <span className="font-bold text-amber-300">+{sel.amount.toLocaleString()} 🪙</span></p>
            <p className="text-[12px] text-[var(--dim)]">{L(lang, "ပြီးဆုံးချိန်", "Finished")}: {fmtYangon(sel.completed_at)}</p>
            <p className="mt-3 font-bold text-emerald-300">{L(lang, "အနိုင်ရသူ ဘက်", "Winning side")}</p>
            <div className="mt-1 grid gap-1.5">
              {sel.winner_names.map((n, j) => (
                <div key={j} className="flex items-center gap-2">
                  <Avatar name={n} color="#7c3aed" size={30} imageUrl={sel.winner_avatars[j] ?? ""} />
                  <PlayerName id={sel.winner_ids[j] ?? 0} name={n} meId={me?.id} className="font-semibold" />
                </div>
              ))}
            </div>
            <p className="mt-3 text-center font-black text-[var(--dim)]">VS</p>
            <p className="font-bold text-rose-300">{L(lang, "တစ်ဖက် အသင်း", "Opponents")}</p>
            <div className="mt-1 grid gap-1.5">
              {sel.opponent_names.map((n, j) => (
                <div key={j} className="flex items-center gap-2">
                  <Avatar name={n} color="#475569" size={30} imageUrl={sel.opponent_avatars[j] ?? ""} />
                  <PlayerName id={sel.opponent_ids[j] ?? 0} name={n} meId={me?.id} className="font-semibold" />
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="relative pb-24">
        <button type="button" className={btnGhost} onClick={() => setFeedView("home")}>‹ {L(lang, "နောက်သို့", "Back")}</button>
        <SectionTitle>🏆 {L(lang, "လတ်တလော အနိုင်ရသူများ — နောက်ဆုံး ၃၀", "Recent winners — last 30")}</SectionTitle>
        {boot.recent_winners.length === 0 ? (
          <p className="text-[var(--dim)]">{L(lang, "ပြီးဆုံးသွားတဲ့ ပွဲ မရှိသေးပါ", "No completed matches yet")}</p>
        ) : (
          <div className={`${cardCls} divide-y divide-[var(--border)]`}>
            {boot.recent_winners.map((w, i) => (
              <button key={i} type="button" className="flex w-full items-center gap-2 py-2 text-left" onClick={() => setWinnerSel(i)} aria-label={`${w.winner_names.join(", ")} — ${matchDescriptor(lang, w)}`}>
                <Avatar name={w.winner_names[0] ?? "?"} color="#7c3aed" size={34} imageUrl={w.winner_avatars[0] ?? ""} />
                <RoleArtImg heroRule={w.hero_rule} settings={boot.settings} size={30} />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{w.winner_names.join(", ")}</p>
                  <p className="truncate text-[11px] text-[var(--dim)]">{matchDescriptor(lang, w)} • {fmtYangon(w.completed_at)}</p>
                </div>
                <p className="shrink-0 font-bold text-amber-300">+{w.amount.toLocaleString()} 🪙</p>
                <span className="shrink-0 text-[var(--dim)]">›</span>
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  // Feature batch (item 6): public Rules page — the 7 fixed rule sets;
  // tapping one shows that mode's CURRENT admin-edited rules, read
  // live from settings (read-only). The strike/forfeiture rule stands
  // at the top so every player sees it upfront.
  if (feedView === "rules") {
    const sec = rulesSel ? FIXED_RULE_SECTIONS.find((x) => x.id === rulesSel) : undefined;
    const secRules = !sec
      ? []
      : sec.id === "brawl"
        ? fixedRulesFor(boot.settings, "brawl", 1)
        : sec.id === "mode_1v1"
          ? fixedRulesFor(boot.settings, "1v1", 1)
          : fixedRulesFor(boot.settings, "classic", Number(sec.id.slice(-1)));
    return (
      <div className="relative pb-24">
        <button type="button" className={btnGhost} onClick={() => { if (rulesSel) setRulesSel(null); else setFeedView("home"); }}>‹ {L(lang, "နောက်သို့", "Back")}</button>
        <SectionTitle>📜 {L(lang, "စည်းကမ်း", "Rules")}</SectionTitle>
        <div className={`${cardCls} mb-3`}>
          <p className="font-bold text-orange-300">⚠️ {L(lang, "ပစ်ဒဏ် စည်းကမ်း", "Strike rule")}</p>
          <p className="mt-1 text-[12px] leading-relaxed">{L(lang, "စည်းကမ်း ချိုးဖောက်ရင် ပစ်ဒဏ် ရပါတယ်။ ပစ်ဒဏ် ၃ ခု ပြည့်ရင် အကောင့် အပြီးတိုင် ပိတ်ပြီး လက်ကျန် coin အားလုံး သိမ်းဆည်းပါတယ်။ ပစ်ဒဏ် တစ်ခုဟာ ၁၅ ရက် ကြာရင် အလိုအလျောက် ပျောက်ပါတယ်။", "Breaking the rules earns a strike. At 3 active strikes the account is permanently banned and its remaining coin balance is forfeited. One strike expires every 15 days.")}</p>
        </div>
        {!sec ? (
          <div className="grid gap-2">
            {FIXED_RULE_SECTIONS.map((s2) => (
              <button key={s2.id} type="button" className={`${cardCls} neon-btn w-full text-left`} onClick={() => setRulesSel(s2.id)}>
                <span className="text-[15px] font-extrabold">{s2.icon} {L(lang, s2.my, s2.en)}</span>
                <span className="float-right text-[var(--dim)]">›</span>
              </button>
            ))}
          </div>
        ) : (
          <div className={cardCls}>
            <p className="font-bold">{sec.icon} {L(lang, sec.my, sec.en)}</p>
            {secRules.length === 0 ? (
              <p className="mt-2 text-[var(--dim)]">{L(lang, "စည်းကမ်း မသတ်မှတ်ရသေးပါ", "No rules set yet")}</p>
            ) : (
              <ol className="mt-2 grid list-decimal gap-1.5 pl-5 text-[13px] leading-relaxed">
                {secRules.map((r, i) => <li key={i}>{r}</li>)}
              </ol>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={homeArtSrc(boot.settings, "header", homeWallpaperArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      {/* Batch 27 (Job 2): account strip INSIDE the z-10 content wrapper so
          the fixed wallpaper can never paint over it. Logged-in only;
          tappable to Profile; solid high-contrast backing. */}
      {me && (
        <button type="button" className="mb-3 flex w-full items-center gap-2.5 rounded-2xl border border-[#caa12f66] bg-[#0b1437]/95 p-2.5 text-left shadow-lg"
          onClick={() => go("more", "profile")} aria-label={L(lang, "ကိုယ်ရေး အချက်အလက် ကြည့်ရန်", "View profile")}>
          <Avatar name={me.name} color={me.avatar_color} size={42} imageUrl={me.avatar_url} />
          <div className="min-w-0 flex-1">
            <p className="truncate font-bold text-[#eef0fb]">{me.name}</p>
            <p className="truncate text-[11px] text-[#c8cee8]">ID: {me.mlbb_id || "—"} • Server: {me.server_id || "—"}</p>
          </div>
          <span className="shrink-0 rounded-full border border-[#e9c767]/60 bg-[#e9c767]/15 px-3 py-1.5 font-black text-[#f3d27a]">🪙 {me.balance.toLocaleString()}</span>
          <span className="shrink-0 rounded-full border border-sky-300/50 bg-sky-400/15 px-3 py-1.5 font-black text-sky-200">⭐ {me.points.toLocaleString()}</span>
        </button>
      )}
      {/* Batch 33: the signed-in player's OWN flagged status only — never
          anyone else's. Tapping goes to Profile edit to fix the ID. */}
      {me && me.mlbb_flagged && (
        <button type="button" onClick={() => go("more", "profile")} className="mb-3 flex w-full items-center gap-2 rounded-2xl border border-rose-400/60 bg-rose-500/15 p-2.5 text-left">
          <span className="text-[13px] font-bold text-rose-200">⚠️ {L(lang, "MLBB ID မတွေ့ပါ — 2 ရက်အတွင်း Profile မှာ ပြင်ပါ", "MLBB ID not found — fix it in Profile within 2 days")}</span>
        </button>
      )}
      {/* Batch 43: Gmail-link warning — shown to every unlinked account
          from the first load that stamped gmail_warn_at until it links.
          The button goes to Profile, where the existing Google link row
          (googleLogin link mode) does the linking. */}
      {me && !me.has_google && me.gmail_warn_at && (
        <div className="mb-3 rounded-2xl border border-amber-400/60 bg-amber-500/15 p-3">
          <p className="text-[13px] font-bold text-amber-200">📧 {L(lang, "Gmail ချိတ်ဖို့ သတိပေးချက်", "Please link your Gmail")}</p>
          <p className="mt-1 text-[12px] leading-relaxed text-amber-100/90">
            {L(lang,
              `သင့် အကောင့်မှာ Google/Gmail မချိတ်ရသေးပါ။ ${gmailDeadlineLabel(me.gmail_warn_at)} နောက်ဆုံးထားပြီး ချိတ်ပေးပါ — အဲဒီနောက်ပိုင်း Gmail မချိတ်ရသေးရင် ချိတ်ပြီးသည်အထိ app ထဲ ဝင်သုံးလို့ ရမှာ မဟုတ်ပါဘူး။ ချိတ်လိုက်ရင် အကောင့်နဲ့ coin တွေ အကုန် ဒီအတိုင်း ပြန်သုံးလို့ ရပါမယ်, ဘာမှ မပျက်ပါဘူး။`,
              `Your account has no Google/Gmail linked yet. Please link it by ${gmailDeadlineLabel(me.gmail_warn_at)} — after that date, app access pauses until you link. Once linked, your account and coins are all there as before; nothing is lost.`)}
          </p>
          <button type="button" onClick={() => go("more", "profile")} className="mt-2 rounded-full bg-amber-400 px-4 py-2 text-[13px] font-extrabold text-[#3a2a00]">
            {L(lang, "Gmail ချိတ်မယ်", "Link Gmail")}
          </button>
        </div>
      )}
      {me && boot.my_vip && (
        <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-2xl border border-[var(--border)] bg-[#0b1437]/85 px-3 py-2 text-[12px]">
          <span className="font-bold text-[#f3d27a]">{vipTierLabel(lang, boot.my_vip.tier)}</span>
          <span className="text-[#c8cee8]">{L(lang, `လွန်ခဲ့တဲ့ ၇ ရက်အတွင်း ${boot.my_vip.matches_7d} ပွဲ`, `${boot.my_vip.matches_7d} matches in the last 7 days`)} • Fee {boot.my_vip.rate}%</span>
          {boot.my_vip.next_at !== null
            ? <span className="text-[var(--dim)]">{L(lang, `နောက်အဆင့်အတွက် နောက် ${Math.max(0, boot.my_vip.next_at - boot.my_vip.matches_7d)} ပွဲ လိုပါတယ်`, `${Math.max(0, boot.my_vip.next_at - boot.my_vip.matches_7d)} more matches to the next tier`)}</span>
            : <span className="font-semibold text-emerald-300">{L(lang, "အမြင့်ဆုံး VIP အဆင့်", "Top VIP tier")}</span>}
          {boot.my_vip.strikes > 0 && <span className="font-bold text-orange-300">⚠️ {L(lang, "ပစ်ဒဏ်", "Strikes")} {boot.my_vip.strikes}/3</span>}
          <button type="button" className="ml-auto font-bold text-[#f3d27a] underline" onClick={() => { setRulesSel(null); setFeedView("rules"); }}>
            📜 {L(lang, "စည်းကမ်း", "Rules")}
          </button>
        </div>
      )}
      {!me && (
        <button type="button" className={`${btnGhost} mb-3 w-full`} onClick={() => { setRulesSel(null); setFeedView("rules"); }}>
          📜 {L(lang, "စည်းကမ်း ကြည့်ရန်", "View the rules")}
        </button>
      )}
      {/* Search */}
      <div className="relative">
        <input
          aria-label="Search"
          {...FIELDS.searchAll.q}
          className={`${inputCls} pl-9`}
          placeholder={L(lang, "ကစားသမား အမည် / MLBB ID / ပြိုင်ပွဲ ရှာရန်…", "Search player, MLBB ID, tournament…")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--dim)]"><Icon d={I.search} className="h-4 w-4" /></span>
      </div>
      {q.trim().length >= 2 && (
        <div className={`${cardCls} mt-2`}>
          {search.isPending && <p className="text-[var(--dim)]">…</p>}
          {search.data?.error && <p className="text-rose-300">{search.data.error}</p>}
          {search.data && !search.data.error && (
            <div className="grid gap-2">
              {search.data.players.map((p) => (
                <div key={p.id} className="flex items-center gap-2 rounded-xl bg-[var(--surface-alt)] p-2">
                  <PlayerAvatar id={p.id} name={p.name} color={p.avatar_color} size={38} imageUrl={p.avatar_url} meId={me?.id} />
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 font-bold">
                      <PlayerName id={p.id} name={p.name} meId={me?.id} className="truncate" />
                      <PresenceDot online={p.is_online} />
                    </p>
                    {p.game_name && <p className="truncate text-[11px] font-semibold text-[#f3d27a]">🎮 {p.game_name}</p>}
                    <p className="text-[11px] text-[var(--dim)]">
                      ID {p.mlbb_id || "—"} ({p.server_id || "—"}) • <span style={{ color: RANK_COLORS[p.rank] ?? "#fbbf24" }} className="font-bold">{p.rank}</span> • 🏆 {p.wins} {L(lang, "အနိုင်", "wins")}
                    </p>
                    {p.friend_state === "added_you" && (
                      <p className="text-[11px] text-emerald-300">👋 {L(lang, "ဒီသူက သင့်ကို Add ထားပါတယ်", "This player added you")}</p>
                    )}
                  </div>
                  {me && (p.friend_state === "friend" ? (
                    <span className="flex shrink-0 items-center gap-1.5">
                      <span className="rounded-full bg-emerald-400/15 px-2 py-1 text-[11px] font-bold text-emerald-300">✅ {L(lang, "သူငယ်ချင်း", "Friends")}</span>
                      <button type="button" className={`${btnPrimary} px-2.5 py-1.5 text-[12px]`}
                        onClick={() => openChat(p.id)}>
                        💬 Chat
                      </button>
                    </span>
                  ) : (
                    <button type="button" className={`${btnPrimary} shrink-0 px-2.5 py-1.5 text-[12px]`}
                      disabled={addFriendMut.isPending}
                      onClick={() => addFriendMut.mutate(p.id)}>
                      ➕ {p.friend_state === "added_you" ? L(lang, "ပြန် Add", "Add back") : L(lang, "Add Friend", "Add Friend")}
                    </button>
                  ))}
                </div>
              ))}
              {search.data.challenges.map((c) => (
                <button key={c.id} type="button" className="rounded-xl border border-[#caa12f66] bg-[var(--surface-alt)] p-3 text-left shadow-[0_0_0_1px_rgba(243,210,122,0.12)]" onClick={() => go("challenge")}>
                  <span className="flex items-start gap-2">
                    <span className="min-w-0 flex-1 font-extrabold">{sizeLabel(c.team_size)} · {arenaLabel(lang, c.arena)}</span>
                    <span className="shrink-0 font-extrabold text-[#f3d27a]">🪙 {c.stake}</span>
                  </span>
                  <span className="mt-1 block text-[11px] text-[var(--dim)]">⚔️ {c.creator_name}</span>
                </button>
              ))}
              {search.data.tournaments.map((t) => (
                <button key={t.id} type="button" className="text-left" onClick={() => go("tournament")}>
                  🏆 {t.name} — 🪙 {t.prize}
                </button>
              ))}
              {search.data.players.length === 0 && search.data.challenges.length === 0 && search.data.tournaments.length === 0 && (
                <p className="text-[var(--dim)]">{L(lang, "မတွေ့ပါ", "No results")}</p>
              )}
            </div>
          )}
        </div>
      )}

      {/* Hero slideshow */}
      <div className="relative mt-3 overflow-hidden rounded-2xl border-2 border-[#caa12f88] shadow-[0_0_0_1px_rgba(243,210,122,0.2),0_0_24px_rgba(233,199,103,0.18),0_14px_30px_rgba(2,6,23,0.5)]">
        <FitImg key={slideSrc} src={slideSrc} alt={HERO_ALT[slideIdx] ?? "Fight for Legendary slideshow ပုံ"} frameClassName="h-44 w-full sm:h-56" imgClassName="slide-anim" />
        <div className="absolute inset-0 bg-gradient-to-t from-[#070b1e]/95 via-transparent to-transparent" />
        <div className="absolute inset-x-0 bottom-0 p-3">
          {boot.settings.banner_title && (
            <p className="text-[22px] font-black uppercase italic tracking-wide text-white drop-shadow-[0_0_12px_rgba(233,199,103,0.8)]">
              {boot.settings.banner_title}
            </p>
          )}
          {boot.settings.banner_subtitle && (
            <p className="text-[11px] font-bold tracking-[0.25em] text-[#f3d27a]">{boot.settings.banner_subtitle}</p>
          )}
          <div className="mt-2 flex items-center gap-1.5">
            {slidePool.map((_, i) => (
              <button key={i} type="button" aria-label={`Slide ${i + 1}`} onClick={() => jumpToSlide(i)}
                className={`h-1.5 rounded-full ${i === slideIdx ? "w-6 bg-[#e9c767]" : "w-2.5 bg-white/40"}`} />
            ))}
            <span className="ml-auto flex gap-1">
              <button type="button" aria-label="Previous slide" className="rounded-full bg-black/50 px-2 py-0.5 text-white"
                onClick={() => jumpToSlide((slideIdx + slidePool.length - 1) % slidePool.length)}>‹</button>
              <button type="button" aria-label="Next slide" className="rounded-full bg-black/50 px-2 py-0.5 text-white"
                onClick={() => jumpToSlide((slideIdx + 1) % slidePool.length)}>›</button>
            </span>
          </div>
        </div>
      </div>

      {(boot.settings.announcement_my || boot.settings.announcement_en) && (
        <div className="mt-3 rounded-xl border border-amber-400/40 bg-amber-400/10 p-2.5 text-amber-200">
          📢 {lang === "en" ? boot.settings.announcement_en || boot.settings.announcement_my : boot.settings.announcement_my || boot.settings.announcement_en}
        </div>
      )}

      {/* Stats */}
      <div className="mt-3 grid grid-cols-4 gap-2">
        {[
          { v: String(boot.stats.online_players), label: L(lang, "အွန်လိုင်း", "Online Players") },
          { v: String(boot.stats.active_matches), label: L(lang, "ဆော့နေဆဲ ပွဲ", "Active Matches") },
          { v: String(boot.stats.completed_matches), label: L(lang, "ပြီးဆုံးပွဲ", "Completed") },
          { v: next ? fmtClock(countdown) : "--:--:--", label: L(lang, "ပြိုင်ပွဲ အထိ", "Tournament In") },
        ].map((s) => (
          <div key={s.label} className="rounded-xl border border-[#caa12f66] bg-[#101c3f]/90 px-1 py-2 text-center shadow-[0_0_0_1px_rgba(243,210,122,0.12)]">
            <p className="text-[14px] font-extrabold text-[#f3d27a]">{s.v}</p>
            <p className="text-[10px] text-[var(--dim)]">{s.label}</p>
          </div>
        ))}
      </div>

      {/* Total paid out (trust counter) */}
      {boot.recent_payouts.length > 0 && (
        <div className="mt-3 flex items-center justify-center gap-2 rounded-xl border-2 border-emerald-400/80 bg-[#052e22] shadow-[0_2px_14px_rgba(0,0,0,0.45)] px-3 py-2">
          <span className="text-[15px]">💸</span>
          <p className="text-[13px] font-bold text-[#a7f3d0]">
            {L(lang, "စုစုပေါင်း ထုတ်ပေးပြီး", "Total paid out")}: {boot.total_paid_kyat.toLocaleString()} {L(lang, "ကျပ်", "Ks")}
          </p>
        </div>
      )}

      {/* Tiles */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        {tiles.map((t) => (
          <button key={t.key} type="button" onClick={() => go(t.tab, t.section)}
            className={`neon-btn rounded-2xl border border-[#caa12f66] p-3 text-left shadow-[0_0_0_1px_rgba(243,210,122,0.12)] ${t.tint}${t.art ? " relative overflow-hidden aspect-square" : ""}`}>
            {t.art ? (
              <>
                <img src={t.art} alt="" aria-hidden draggable={false} className="absolute inset-0 h-full w-full object-cover" />
                <div aria-hidden className="absolute inset-0 bg-[linear-gradient(to_top,rgba(3,6,18,0.85)_0%,rgba(3,6,18,0.25)_52%,rgba(3,6,18,0.18)_100%)]" />
                <div className="relative flex h-full flex-col">
                  <span className={t.glow}><Icon d={t.icon} className="h-6 w-6" /></span>
                  <div className="mt-auto">
                    <p className="mt-1.5 font-bold [text-shadow:0_1px_6px_rgba(0,0,0,0.8)]">{t.label}</p>
                    <p className="text-[10px] text-slate-300/85 [text-shadow:0_1px_6px_rgba(0,0,0,0.8)]">{t.sub}</p>
                  </div>
                </div>
              </>
            ) : (
              <>
                <span className={t.glow}><Icon d={t.icon} className="h-6 w-6" /></span>
                <p className="mt-1.5 font-bold">{t.label}</p>
                <p className="text-[10px] text-[var(--dim)]">{t.sub}</p>
              </>
            )}
          </button>
        ))}
      </div>

      {/* Current lobbies — the header carries the live count of OPEN
          lobbies from bootstrap stats.open_challenges (challenges with
          status "open" — the single source, the same number the
          Challenge tab header shows). Tapping the header/badge opens
          the Challenge board, whose open section lists every open
          lobby's full card with a Join action. N=0 renders "Active 0". */}
      <button type="button" onClick={() => go("challenge")}
        aria-label={`${L(lang, "လတ်တလော ပွဲစဉ်များ", "Latest matches")} — Active ${boot.stats.open_challenges} — ${L(lang, "ပွင့်နေတဲ့ lobby များ ကြည့်ရန်", "view open lobbies")}`}
        className="neon-btn mt-4 flex w-full items-center gap-2 text-left">
        <span className="text-[16px] font-extrabold">⚔️ {L(lang, "လတ်တလော ပွဲစဉ်များ", "Latest matches")}</span>
        <span className="rounded-full bg-emerald-400/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
          Active {boot.stats.open_challenges}
        </span>
        <span className="ml-auto text-[var(--dim)]">›</span>
      </button>
      <p className="mt-1 text-[11px] text-[var(--dim)]">
        {L(lang, "နှိပ်ရင် ပွင့်နေတဲ့ lobby အားလုံး မြင်ရပြီး ကြိုက်တဲ့ lobby ကို ဝင်မယ် နှိပ်ပြီး ဝင်လို့ရပါတယ်", "Tap to see every open lobby and join the one you like")}
      </p>
      {/* Batch 13 Add.3 (Item 8) count line, Batch 14 (C6): now a
          BUTTON opening the spectator Playing view. The count still
          comes from bootstrap stats.live_matches (status exactly
          "live") — the same single source getLiveMatches reads, so the
          line and the view can never disagree. */}
      <button type="button" onClick={openPlaying}
        aria-label={`${L(lang, `လက်ရှိ ကစားနေသောပွဲစဉ် · ${boot.stats.live_matches} ပွဲ`, `Currently playing · ${boot.stats.live_matches} matches`)} — ${L(lang, "ကြည့်ရန်", "view")}`}
        className="neon-btn mt-2 flex items-center gap-1.5 text-left text-[12px] font-bold text-rose-300">
        <span className="live-dot inline-block h-2 w-2 rounded-full bg-rose-500" aria-hidden="true" />
        🔴 {L(lang, `လက်ရှိ ကစားနေသောပွဲစဉ် · ${boot.stats.live_matches} ပွဲ`, `Currently playing · ${boot.stats.live_matches} matches`)}
        <span className="text-[var(--dim)]">›</span>
      </button>

      {/* Recent withdrawals (real paid withdrawals, names masked) —
          Batch 11: this section renders ALWAYS, with an honest empty
          state when nothing has been paid out yet. Only the FIRST 3
          show; a button expands to all (Batch 6). The payload itself
          carries only masked name + method + amount — never the payout
          phone or the payout account name. */}
      <button type="button" className="mt-5 mb-2 block text-left" onClick={() => setFeedView("payouts")} aria-label={L(lang, "လတ်တလော ငွေထုတ်ယူမှုများ — နောက်ဆုံး ၃၀ ကြည့်ရန်", "Latest withdrawals — view last 30")}>
        <span className="text-base font-bold">💸 {L(lang, "လတ်တလော ငွေထုတ်ယူမှုများ", "Latest withdrawals")} <span className="text-[var(--dim)]">›</span></span>
      </button>
      {boot.recent_payouts.length === 0 ? (
        <p className="text-[var(--dim)]">{L(lang, "ငွေထုတ်ယူမှု မရှိသေးပါ — ပထမဆုံး ငွေထုတ်သူ ဒီမှာ ပေါ်လာပါမယ်။", "No withdrawals yet — the first paid withdrawal will appear here.")}</p>
      ) : (
        <>
          <div className={`${cardCls} divide-y divide-[var(--border)]`}>
            {boot.recent_payouts.slice(0, 3).map((po, i) => (
              <div key={i} className="flex items-center gap-2 py-1.5">
                <span className="text-emerald-300">💸</span>
                <p className="min-w-0 flex-1 font-semibold">{maskNameClient(po.name)}</p>
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${po.method === "wave" ? "bg-sky-400/20 text-sky-300" : "bg-amber-400/20 text-amber-300"}`}>
                  {po.method === "wave" ? "Wave" : "KPay"}
                </span>
                <p className="shrink-0 font-bold text-emerald-300">{po.amount_kyat.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</p>
                <p className="shrink-0 text-[11px] text-[var(--dim)]">{fmtAgo(po.decided_at, lang)}</p>
              </div>
            ))}
          </div>
          {boot.recent_payouts.length > 3 && (
            <button type="button" className={`${btnGhost} mt-2 w-full`}
              onClick={() => setFeedView("payouts")}>
              {L(lang, "နောက်ဆုံး ၃၀ ကြည့်မယ် ▾", "View last 30 ▾")}
            </button>
          )}
        </>
      )}

      {/* Recent winners (Batch 11) — the latest completed matches from
          the bootstrap recent_winners feed: shared match descriptor,
          winner name(s), the amount won, and the completion time. */}
      <button type="button" className="mt-5 mb-2 block text-left" onClick={() => setFeedView("winners")} aria-label={L(lang, "လတ်တလော အနိုင်ရသူများ — နောက်ဆုံး ၃၀ ကြည့်ရန်", "Recent winners — view last 30")}>
        <span className="text-base font-bold">🏆 {L(lang, "လတ်တလော အနိုင်ရသူများ", "Recent winners")} <span className="text-[var(--dim)]">›</span></span>
      </button>
      {boot.recent_winners.length === 0 ? (
        <p className="text-[var(--dim)]">{L(lang, "ပြီးဆုံးသွားတဲ့ ပွဲ မရှိသေးပါ — ပထမဆုံး အနိုင်ရသူ ဒီမှာ ပေါ်လာပါမယ်။", "No completed matches yet — the first winner will appear here.")}</p>
      ) : (
        <>
        <div className={`${cardCls} divide-y divide-[var(--border)]`}>
          {boot.recent_winners.slice(0, 5).map((w, i) => (
            <button key={i} type="button" className="flex w-full items-center gap-2 py-1.5 text-left" onClick={() => setWinnerSel(i)} aria-label={`${w.winner_names.join(", ")} — ${matchDescriptor(lang, w)}`}>
              <span className="text-amber-300">🏆</span>
              <RoleArtImg heroRule={w.hero_rule} settings={boot.settings} size={28} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">
                  {w.winner_names.map((n, j) => (
                    <span key={j}>
                      {j > 0 && ", "}
                      <PlayerName id={w.winner_ids[j] ?? 0} name={n} meId={me?.id} />
                    </span>
                  ))}
                </p>
                <p className="truncate text-[11px] text-[var(--dim)]">{matchDescriptor(lang, w)}</p>
              </div>
              <p className="shrink-0 font-bold text-amber-300">+{w.amount.toLocaleString()} 🪙</p>
              <p className="shrink-0 text-[11px] text-[var(--dim)]">{fmtAgo(w.completed_at, lang)}</p>
            </button>
          ))}
        </div>
        {boot.recent_winners.length > 5 && (
          <button type="button" className={`${btnGhost} mt-2 w-full`} onClick={() => setFeedView("winners")}>
            {L(lang, "နောက်ဆုံး ၃၀ ကြည့်မယ် ▾", "View last 30 ▾")}
          </button>
        )}
        </>
      )}

      {/* Top players */}
      <SectionTitle>👑 {L(lang, "ထိပ်တန်း ကစားသမားများ", "Top Players")}</SectionTitle>
      {boot.top_players.length === 0 ? (
        <p className="text-[var(--dim)]">{L(lang, "ကစားသမား မရှိသေးပါ — ပထမဆုံး အကောင့် ဖွင့်ပါ။", "No players yet — create the first account below.")}</p>
      ) : (
        <div className={`${cardCls} divide-y divide-[var(--border)]`} style={leaderboardFrameStyle(boot.settings)}>
          {boot.top_players.map((p, i) => (
            <div key={p.id} className="flex items-center gap-2 py-2">
              <span className="w-5 text-center font-black text-amber-400">{i + 1}</span>
              <PlayerAvatar id={p.id} name={p.name} color={p.avatar_color} size={30} imageUrl={p.avatar_url} meId={me?.id} />
              <div className="flex-1">
                <p className="font-bold"><PlayerName id={p.id} name={p.name} meId={me?.id} /> {me && p.id === me.id && <span className="text-[#f3d27a]">(သင်)</span>}</p>
                <p className="text-[11px] text-[var(--dim)]">{p.rank} • {p.wins}W / {p.losses}L • {p.win_rate}%</p>
              </div>
              <span className="text-[var(--dim)]">Rep {p.reputation}</span>
            </div>
          ))}
        </div>
      )}
      </div>
    </div>
  );
}

type LiveMatch = ApiResponse<typeof api, "getLiveMatches">["matches"][number];

/** Batch 14 (C6): the spectator "currently playing" view — opened from
 *  Home's count line. Reads ONLY the public getLiveMatches payload
 *  (descriptor, both sides' players + IGNs, stake/pot/fee/share, fixed
 *  rules, status/start): it never renders chat, voice, ready or result
 *  controls. A viewer who is IN the match additionally gets the normal
 *  "enter match" button into the real room. */
function PlayingView({ lang, me, back, openMatch }: {
  lang: Lang;
  me: Player | null;
  back: () => void;
  openMatch: (id: number) => void;
}) {
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const q = useQuery({
    queryKey: ["liveMatches"],
    queryFn: () => api.getLiveMatches({}),
    refetchInterval: 15000,
  });
  const matches = q.data?.matches ?? [];
  const selected = matches.find((m) => m.id === selectedId) ?? null;
  const sidePlayers = (m: LiveMatch, side: "A" | "B") =>
    m.participants.length > 0
      ? m.participants.filter((p) => p.side === side).map((p) => p.player)
      : [side === "A" ? m.player_a : m.player_b];
  const isMine = (m: LiveMatch) =>
    !!me &&
    (m.player_a.id === me.id ||
      m.player_b.id === me.id ||
      m.participants.some((p) => p.player_id === me.id));
  const teamCard = (m: LiveMatch, side: "A" | "B") => {
    const leader = side === "A" ? m.player_a : m.player_b;
    return (
      <div className={cardCls}>
        <p className="font-extrabold">{side === "A" ? "🔵 Team A" : "🔴 Team B"}</p>
        <div className="mt-2 grid gap-2">
          {sidePlayers(m, side).map((p) => (
            <div key={p.id} className="flex items-center gap-2">
              <Avatar name={p.name} color={p.avatar_color} size={34} imageUrl={p.avatar_url} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold">
                  {p.name}
                  {p.id === leader.id && <span className="ml-1.5 rounded-full bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">👑 {L(lang, "အသင်းခေါင်း", "Leader")}</span>}
                </p>
                <p className="truncate text-[11px] text-[var(--dim)]">
                  {p.game_name ? `🎮 ${p.game_name} • ` : ""}<span style={{ color: RANK_COLORS[p.rank] ?? "#fbbf24" }} className="font-bold">{p.rank}</span> • 🏆 {p.wins}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  };
  return (
    <div>
      <button type="button" className={`${btnGhost} mb-2`} onClick={() => (selected ? setSelectedId(null) : back())}>
        ‹ {L(lang, "ပြန်သွားရန်", "Back")}
      </button>
      {!selected ? (
        <>
          <SectionTitle>🔴 {L(lang, "လက်ရှိ ကစားနေသောပွဲစဉ်များ", "Matches being played now")}</SectionTitle>
          {q.isPending ? (
            <p className="text-[var(--dim)]">Loading…</p>
          ) : matches.length === 0 ? (
            <p className="text-[var(--dim)]">{L(lang, "အခု ဆော့နေတဲ့ ပွဲ မရှိသေးပါ", "No matches are being played right now")}</p>
          ) : (
            <div className="grid gap-2">
              {matches.map((m) => (
                <button key={m.id} type="button" onClick={() => setSelectedId(m.id)}
                  className={`${cardCls} neon-btn w-full text-left`}>
                  <span className="flex items-center gap-2">
                    <RoleArtImg heroRule={m.hero_rule} size={30} />
                    <span className="text-[15px] font-extrabold">{matchDescriptor(lang, m)}</span>
                    {m.status === "live" ? (
                      <span className="live-dot rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-extrabold text-rose-300">● LIVE</span>
                    ) : (
                      <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-extrabold text-amber-300">🟡 {L(lang, "လူပြည့် — စတင်ရန် စောင့်နေ", "Full — starting soon")}</span>
                    )}
                  </span>
                  <span className="mt-1 block text-[12px] text-[var(--dim)]">
                    {m.code} • 🪙 {L(lang, "ထည့်ငွေ", "Stake")} {m.stake.toLocaleString()} • {L(lang, "စုစုပေါင်း", "Pot")} {m.pot.toLocaleString()}
                  </span>
                  <span className="mt-1 block truncate font-semibold">{m.player_a.name} <span className="text-rose-300">VS</span> {m.player_b.name}</span>
                  <span className="block text-[11px] text-[var(--dim)]">🕐 {fmtDate(m.started_at ?? m.created_at)}</span>
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <RoleArtImg heroRule={selected.hero_rule} size={34} />
            <p className="text-[17px] font-extrabold">{matchDescriptor(lang, selected)}</p>
            {selected.status === "live" ? (
              <span className="live-dot rounded-full bg-rose-500/20 px-2 py-0.5 text-[10px] font-extrabold text-rose-300">● LIVE</span>
            ) : (
              <span className="rounded-full bg-amber-400/20 px-2 py-0.5 text-[10px] font-extrabold text-amber-300">🟡 {L(lang, "လူပြည့် — စတင်ရန် စောင့်နေ", "Full — starting soon")}</span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--dim)]">{selected.code} • 🕐 {L(lang, "စတင်ချိန်", "Started")} {fmtDate(selected.started_at ?? selected.created_at)}</p>
          <div className="mt-3 grid gap-2">
            {teamCard(selected, "A")}
            {teamCard(selected, "B")}
          </div>
          <div className={`${cardCls} mt-3 grid grid-cols-2 gap-2 text-center`}>
            {[
              { v: selected.stake.toLocaleString(), l: L(lang, "ထည့်ငွေ (တစ်ယောက်)", "Stake (per player)") },
              { v: selected.pot.toLocaleString(), l: L(lang, "စုစုပေါင်း (Pot)", "Pot") },
              { v: `${selected.fee_label ? `${selected.fee_label} · ` : ""}${selected.fee_amount.toLocaleString()}`, l: L(lang, "Fee", "Fee") },
              { v: selected.per_winner_share.toLocaleString(), l: L(lang, "အနိုင်ရသူ တစ်ယောက် ရငွေ", "Per-winner share") },
            ].map((f) => (
              <div key={f.l} className="rounded-lg bg-[var(--surface-alt)] py-2">
                <p className="font-extrabold text-[#f3d27a]">🪙 {f.v}</p>
                <p className="text-[10px] text-[var(--dim)]">{f.l}</p>
              </div>
            ))}
          </div>
          {selected.custom_rules && (
            <p className="mt-3 whitespace-pre-line rounded-lg bg-[var(--surface-alt)] p-2 text-[12px]">📜 {selected.custom_rules}</p>
          )}
          <p className="mt-2 text-[12px] text-[var(--dim)]">
            {L(lang, "အခြေအနေ", "Status")}: <b className="text-rose-300">LIVE</b> • {fmtDate(selected.started_at ?? selected.created_at)}
          </p>
          {isMine(selected) && (
            <button type="button" className={`${btnPrimary} glow-cyan mt-3 w-full py-2.5`} onClick={() => openMatch(selected.id)}>
              ⚔️ {L(lang, "ပွဲထဲဝင်မယ်", "Enter match")}
            </button>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Challenge board ---------- */

/** Batch 55 (owner, 2026-12-24): Hook Duel lives INSIDE the stake /
 *  Challenge tab as a peer of the MLBB 1v1–5v5 challenges — never in
 *  the "နောက်ထပ်" (More) menu. ChallengeHub (below HookView) renders
 *  the two-way selector; the App shell owns which game is selected so
 *  the Home tile can land straight on Hook Duel. */
type ChallengeGame = "mlbb" | "hook";

function ChallengeView({ lang, me, settings, openMatch, openCount, lobbySignal, directSignal, openRules }: {
  lang: Lang;
  me: Player | null;
  settings: Settings;
  openMatch: (id: number) => void;
  // Batch 36: route to the public Rules page (Home tab) — used by the
  // creation wizard's rules prompt ("မဖတ်ရသေးဘူး" = not read yet).
  openRules: () => void;
  // Batch 13: App-shell routing for challenge invites — when this
  // changes, the lobby overlay opens for that challenge id.
  lobbySignal?: { id: number; nonce: number } | null;
  // Batch 13 Add.3 (Item 10): App-shell routing for friend-directed
  // 1v1 challenges — when this changes, the creation wizard opens in
  // directed mode for that friend.
  directSignal?: { id: number; name: string; nonce: number } | null;
  // Open-lobby count from bootstrap stats.open_challenges — the SAME
  // single source as the Home "Active N" badge.
  openCount: number;
}) {
  const qc = useQueryClient();
  const [fArena, setFArena] = useState("all");
  const [fSize, setFSize] = useState(0);
  const [fRule, setFRule] = useState("all");
  const [fStake, setFStake] = useState(0);
  const [showCreate, setShowCreate] = useState(false);
  // The creator's own lobby room (opened from "🚪 Lobby ထဲ ဝင်ရန်" on
  // their open lobby card): the challenge id being watched, or null.
  const [lobbyId, setLobbyId] = useState<number | null>(null);
  // Batch 13: friends invite sheet inside the open-lobby overlay.
  const [showLobbyInvite, setShowLobbyInvite] = useState(false);
  useEffect(() => {
    if (lobbySignal) setLobbyId(lobbySignal.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lobbySignal?.nonce]);
  // Batch 13 Add.3 (Item 10): directed mode — the friend this wizard
  // run is challenging, or null for a normal public challenge. Size is
  // FIXED at 1 in directed mode (the size step renders locked).
  const [directTarget, setDirectTarget] = useState<{ id: number; name: string } | null>(null);
  useEffect(() => {
    if (directSignal) {
      resetWizard();
      setDirectTarget({ id: directSignal.id, name: directSignal.name });
      setSize(1);
      setStep(2);
      setShowCreate(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [directSignal?.nonce]);
  // Strictly sequential wizard: NOTHING is pre-selected. Every pick starts
  // unset (null / empty) and a step unlocks only when the previous ones
  // are done — no defaults, no jumping ahead.
  const [arena, setArena] = useState<"1v1" | "classic" | "brawl" | null>(null);
  const [size, setSize] = useState<number | null>(null);
  const [rule, setRule] = useState<string | null>(null);
  const [stakeText, setStakeText] = useState("");
  const stake = stakeText.trim() === "" ? 0 : Math.max(0, Math.floor(Number(stakeText) || 0));
  const [saveFav, setSaveFav] = useState(false);
  const [favName, setFavName] = useState("");
  const [favNameError, setFavNameError] = useState("");
  const [msg, setMsg] = useState("");
  const minStake = settings.challenge_min_stake_coins;
  // Rules are the Admin's FIXED terms for the chosen (mode × team size),
  // stamped onto the challenge by the server — players can never add
  // rules, so there is deliberately no rules input anywhere in this
  // form. Batch 36: the terms are no longer previewed in the wizard
  // either — step 4 shows only the read-confirmation prompt (below).
  const [step, setStep] = useState(1);
  const [sameHero, setSameHero] = useState("");
  // Brawl (Batch 10): Brawl has NO hero rule — the wizard never asks
  // for one, heroRuleValue auto-stamps BRAWL_HERO_RULE ("any"), and
  // the hero step counts as complete the moment Brawl is picked. For
  // every other mode the picked rule is used exactly as before.
  const isBrawl = arena === "brawl";
  const heroRuleValue = isBrawl
    ? BRAWL_HERO_RULE
    : rule === "same"
      ? (sameHero.trim() ? `same:${sameHero.trim()}` : "same")
      : (rule ?? "");
  const myBalance = me?.balance ?? 0;
  const stakeValid = stake >= minStake && stake <= myBalance;
  // Feature batch (item 1): Same Hero REQUIRES the hero name — the
  // hero step is not done (and the wizard cannot complete) until a
  // name is typed; the server rejects a bare "same" for size 1 too.
  const heroStepDone = isBrawl || (rule !== null && (rule !== "same" || sameHero.trim() !== ""));
  const picksDone = size !== null && arena !== null && heroStepDone;
  const wizardComplete = picksDone && stakeValid;
  // Batch 36: the room-creation rules prompt. Until the player has
  // answered "ဖတ်ပြီးပြီ" once (persisted server-side on their
  // account via acknowledgeRules → me.rules_ack), step 4 shows ONLY
  // the small prompt instead of the full fixed-rules list, and the
  // create button stays disabled (the server enforces it too).
  // ackLocal flips the UI the moment the answer is saved, before the
  // bootstrap refetch lands.
  const [ackLocal, setAckLocal] = useState(false);
  const rulesAcked = !!me?.rules_ack || ackLocal;
  const ackMut = useMutation({
    mutationFn: () => api.acknowledgeRules({ player_id: me!.id }),
    onSuccess: (r) => {
      if (r.ok) { setAckLocal(true); qc.invalidateQueries(); }
      else toastError(r.error);
    },
    onError: () => toastError(L(lang, "သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ", "Could not save — please try again")),
  });
  const resetWizard = () => {
    setArena(null);
    setSize(null);
    setRule(null);
    setStakeText("");
    setSameHero("");
    setStep(1);
    setSaveFav(false);
    setFavName("");
  };
  // After a pick, advance to the first incomplete step (or step 4 when
  // every pick is done). Computed from the NEW value, since state updates
  // land asynchronously.
  const pickSize = (n: number) => {
    setSize(n);
    // Matrix reset: a mode picked for a previous size that is illegal at
    // the new size (e.g. Brawl at 3v3) must NOT carry over — clear the
    // mode (and the rule that depended on it) and re-ask the mode step,
    // which now offers only this size's legal modes.
    if (arena !== null && !sizesForArena(arena).includes(n)) {
      setArena(null);
      setRule(null);
      setSameHero("");
      setMsg(L(lang,
        `${arenaLabel(lang, arena)} က size ${n}v${n} မှာ မရှိပါ — mode ပြန်ရွေးပါ`,
        `${arenaLabel(lang, arena)} is not available at ${n}v${n} — pick the mode again`));
      setStep(2);
      return;
    }
    // Hero-rule reset (same notice pattern as the mode reset above): a
    // hero rule that is illegal at the new size must NOT carry over —
    // Same Hero picked at 1v1 is gone at 2v2–5v5, and Any Hero /
    // Discuss picked at 2v2–5v5 are gone at 1v1. Clear the selection
    // and re-ask the hero-rule step, which now offers only this
    // size's legal rules.
    if (rule !== null && !isHeroRuleValidForSize(heroRuleValue, n)) {
      const oldLabel = heroRuleLabel(lang, heroRuleValue);
      setRule(null);
      setSameHero("");
      setMsg(L(lang,
        `${oldLabel} က size ${n}v${n} မှာ မရှိပါ — Hero role ပြန်ရွေးပါ`,
        `${oldLabel} is not available at ${n}v${n} — pick the hero role again`));
      setStep(arena === null ? 2 : 3);
      return;
    }
    setStep(arena === null ? 2 : arena === "brawl" ? 4 : rule === null ? 3 : 4);
  };
  const pickArena = (a: "1v1" | "classic" | "brawl") => {
    setArena(a);
    // Arena ↔ size coupling: if the already-picked size is illegal for
    // this arena, clear it and send the player back to the size step —
    // which now offers ONLY this arena's legal sizes.
    if (size !== null && !sizesForArena(a).includes(size)) {
      setSize(null);
      setMsg(L(lang,
        `${arenaLabel(lang, a)} မှာ ${sizesForArena(a).map((n) => `${n}v${n}`).join(" / ")} ပဲ ရပါတယ် — size ပြန်ရွေးပါ`,
        `${arenaLabel(lang, a)} allows only ${sizesForArena(a).map((n) => `${n}v${n}`).join(" / ")} — pick the size again`));
      setStep(1);
      return;
    }
    // Brawl (Batch 10): the hero step is SKIPPED — it auto-completes
    // as Any Hero (no hero rule) and the flow goes straight to the stake step. The
    // auto-stamp never writes into `rule`, so switching back to 1v1
    // Room / Classic returns the hero step to its normal required
    // state (rule is still null → step 3 must be picked).
    setStep(a === "brawl" ? 4 : rule === null ? 3 : 4);
  };
  const pickRule = (r: string) => {
    setRule(r);
    // "Same Hero" stays on step 3 so the hero name can be typed first.
    if (r !== "same") setStep(4);
  };

  const board = useQuery({
    queryKey: ["challenges", fArena, fSize, fRule, fStake, me?.id ?? 0],
    queryFn: () => api.listChallenges({ arena: fArena, team_size: fSize, hero_rule: fRule, rank: "all", max_stake: fStake, player_id: me?.id ?? 0 }),
    refetchInterval: 5000,
  });
  const preview = useQuery({
    queryKey: ["feePreview", arena, stake, size],
    queryFn: () => api.feePreview({ arena: arena ?? "classic", stake, team_size: size ?? 1 }),
    enabled: stake > 0 && arena !== null,
  });
  const saved = useQuery({
    queryKey: ["savedRules", me?.id],
    queryFn: () => api.listSavedRules({ player_id: me!.id }),
    enabled: !!me,
  });
  // The signed-in player's own matches, split by the Challenge tab's three
  // sections: accepted (ready_check) vs being played (live / result /
  // dispute). Same query key as the App shell's floating-button source, so
  // both read one shared cache.
  const myMatchesQ = useQuery({
    queryKey: ["myMatches", me?.id],
    queryFn: () => api.myMatches({ player_id: me!.id }),
    enabled: !!me,
    refetchInterval: 8000,
  });
  const myAccepted = (myMatchesQ.data?.matches ?? []).filter((m) => m.status === "ready_check");
  const myPlaying = (myMatchesQ.data?.matches ?? []).filter((m) =>
    ["live", "result_pending", "disputed"].includes(m.status));
  const createMut = useMutation({
    mutationFn: async () => {
      // Brawl needs no picked rule — heroRuleValue auto-stamps "any" (Any Hero).
      if (!arena || !size || (arena !== "brawl" && !rule)) {
        return { ok: false, error: L(lang, "အဆင့်တွေ အရင် အကုန် ရွေးပါ", "Complete every step first"), challenge_id: 0 };
      }
      if (saveFav) {
        if (!favName.trim()) {
          setFavNameError(L(lang, "သိမ်းထားမယ့် ပုံစံ အမည် ထည့်ပါ", "Enter a name for the favorite you want to save"));
          return { ok: false, error: L(lang, "သိမ်းထားမယ့် ပုံစံ အမည် ထည့်ပါ", "Enter a name for the favorite you want to save"), challenge_id: 0 };
        }
        setFavNameError("");
        // Favorites keep arena/size/hero_rule only — never rule text:
        // rules always come from the (mode × size) fixed list.
        await api.saveRule({ player_id: me!.id, name: favName.trim(), arena, team_size: size, hero_rule: heroRuleValue, custom_rules: "" });
      }
      return api.createChallenge({
        player_id: me!.id, arena, team_size: size, hero_rule: heroRuleValue,
        rank_restriction: "", custom_rules: "", stake,
        // Batch 13 Add.3 (Item 10): directed mode targets the one
        // friend; normal wizard runs stay public (0).
        invited_player_id: directTarget?.id ?? 0,
      });
    },
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "Challenge တင်ပြီးပါပြီ ✓", "Challenge posted ✓") : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) {
        const wasDirected = directTarget;
        setShowCreate(false);
        resetWizard();
        setDirectTarget(null);
        qc.invalidateQueries();
        // Directed: land the creator straight in their new lobby view.
        if (wasDirected && r.challenge_id) setLobbyId(r.challenge_id);
      }
    },
  });
  const acceptMut = useMutation({
    mutationFn: (id: number) => api.acceptChallenge({ player_id: me!.id, challenge_id: id }),
    onSuccess: (r) => {
      if (r.ok && r.match_id) { qc.invalidateQueries(); openMatch(r.match_id); }
      else { setMsg(r.error); toastError(r.error); }
    },
  });
  const cancelMut = useMutation({
    mutationFn: (id: number) => api.cancelChallenge({ player_id: me!.id, challenge_id: id }),
    onSuccess: (r) => {
      if (r.ok) qc.invalidateQueries();
      else { setMsg(r.error); toastError(r.error); }
    },
  });
  // Batch 45 (corrected): OPEN slot join from the board — a still-filling
  // match lobby (2v2–5v5) takes any signed-in player on the side they
  // pick; no team membership needed. Success lands straight in the room.
  const joinSlotMut = useMutation({
    mutationFn: (args: { matchId: number; side: "A" | "B" }) =>
      api.joinMatchSlot({ match_id: args.matchId, player_id: me!.id, side: args.side }),
    onSuccess: (r, vars) => {
      if (r.ok) { qc.invalidateQueries(); openMatch(vars.matchId); }
      else { setMsg(r.error); toastError(r.error); }
    },
  });
  // Batch 13: open-lobby invites — same friends list query as the match
  // room (shared cache key), loaded only while the sheet is open, and
  // the extended inviteToMatch with a challenge target.
  const lobbyFriendsQ = useQuery({
    queryKey: ["friends", me?.id],
    queryFn: () => api.friendsAction({ action: "list", player_id: me!.id, friend_id: 0 }),
    enabled: !!me && showLobbyInvite,
  });
  const lobbyInviteMut = useMutation({
    mutationFn: (args: { challengeId: number; friendId: number }) =>
      api.inviteToMatch({ match_id: 0, challenge_id: args.challengeId, player_id: me!.id, friend_id: args.friendId }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "ဖိတ်ပြီးပါပြီ ✓ — friend ဆီ noti ရောက်ပါမယ်", "Invited ✓ — your friend got a notification") : r.error);
      if (!r.ok) toastError(r.error);
    },
  });
  // Batch 44: never auto-reload over the create wizard, the lobby
  // overlay or its invite sheet, or an in-flight challenge mutation
  // (create / accept / cancel / rules-ack / lobby invite).
  useUpdateBlocker("challenge-overlay", showCreate || lobbyId !== null || showLobbyInvite);
  useUpdateBlocker("challenge-submitting",
    ackMut.isPending || createMut.isPending || acceptMut.isPending || cancelMut.isPending || lobbyInviteMut.isPending || joinSlotMut.isPending);

  // The board query returns every open challenge PLUS every still-filling
  // match lobby (Batch 45 corrected: a matched 2v2–5v5 lobby stays on
  // the board until full/started, so anyone can find it and join a side).
  // The signed-in player's OWN open challenges render in their own 👤
  // section and are EXCLUDED from the open board below; match lobbies
  // always render on the board (their card shows Enter instead of Join
  // for players already inside).
  const allOpen = board.data?.challenges ?? [];
  const myLobbies = me ? allOpen.filter((c) => !c.is_match_lobby && c.creator.id === me.id) : [];
  const boardOthers = me ? allOpen.filter((c) => c.is_match_lobby || c.creator.id !== me.id) : allOpen;
  // Lobby-room sources: the watched challenge while it is still open,
  // and the match it turned into once someone accepted it.
  const lobbyChallenge = lobbyId !== null ? allOpen.find((c) => c.id === lobbyId && !c.is_match_lobby) ?? null : null;
  const lobbyMatch = lobbyId !== null
    ? (myMatchesQ.data?.matches ?? []).find((m) => m.challenge_id === lobbyId) ?? null
    : null;
  type BoardChallenge = (typeof allOpen)[number];
  const boardCard = (c: BoardChallenge) => (
    <div key={c.is_match_lobby ? `match-${c.match_id}` : `ch-${c.id}`} className={`${cardCls} wait-card relative overflow-hidden`}>
      {/* Batch 21 (D): descriptor is THE headline; the stake is the one
          prominent gold figure beside it. At most ONE chip renders —
          a directed badge when this is a directed challenge, else the
          status chip. All secondary meta sits in ONE muted 11px line. */}
      <div className="flex items-start gap-2">
        <RoleArtImg heroRule={c.hero_rule} settings={settings} size={38} />
        <p className="min-w-0 flex-1 text-[16px] font-extrabold">{matchDescriptor(lang, c)}</p>
        <p className="shrink-0 text-[16px] font-extrabold text-[#f3d27a]">🪙 {c.stake}</p>
      </div>
      {/* Batch 13 Add.3 (Item 10): directed-challenge badges — for the
          invitee on the board, and for the creator in my-lobbies. */}
      {!!c.invited_player_id && me && c.invited_player_id === me.id && (
        <p className="mt-2 inline-block rounded-full bg-fuchsia-500/20 px-2.5 py-1 text-[11px] font-bold text-fuchsia-200">
          📩 {L(lang, "သင့်ကို တိုက်ရိုက် စိန်ခေါ်ထားပါတယ်", "Directed at you")}
        </p>
      )}
      {!!c.invited_player_id && me && c.creator.id === me.id && (
        <p className="mt-2 inline-block rounded-full bg-fuchsia-500/20 px-2.5 py-1 text-[11px] font-bold text-fuchsia-200">
          📩 {L(lang, "တိုက်ရိုက် စိန်ခေါ်မှု (1v1)", "Direct challenge (1v1)")}
        </p>
      )}
      <div className="mt-2 flex items-center gap-2">
        <PlayerAvatar id={c.creator.id} name={c.creator.name} color={c.creator.avatar_color} size={38} imageUrl={c.creator.avatar_url} meId={me?.id} />
        <div className="min-w-0 flex-1">
          <p className="font-bold"><PlayerName id={c.creator.id} name={c.creator.name} meId={me?.id} /> <span className="text-[11px] font-normal" style={{ color: RANK_COLORS[c.creator.rank] ?? "#f3d27a" }}>{c.creator.rank}</span></p>
        </div>
        {!c.invited_player_id && <StatusChip status={c.status} />}
      </div>
      <p className="mt-2 text-[11px] leading-relaxed text-[var(--dim)]">
        🪙 {L(lang, "ဝင်ကြေး (တစ်ယောက်)", "Entry (per player)")} • 🎯 Pot: {c.pot} • <span title={L(lang, "စောင့်နေသူ အရေအတွက်", "Players in lobby")}>👥 {c.team_size > 1 ? (c.is_match_lobby ? c.team_a_roster.length + c.team_b_roster.length : c.team_a_roster.length) : 1}/{2 * c.team_size}</span> • Fee: {c.fee_amount} ({c.fee_label}) • <span className="text-emerald-300/90">🏆 {c.team_size > 1 ? L(lang, "နိုင်ရင် တစ်ယောက်", "Each winner gets") : L(lang, "နိုင်ရင်", "Winner gets")} {c.payout_preview}</span> • {fmtDate(c.created_at)}
      </p>
      {/* Batch 45 (corrected): live occupancy for team lobbies — who is
          already in on EACH side (names, from the server rosters that
          the 5s board poll refreshes), so everyone can see a lobby
          filling before it is full. Open challenges show the creator's
          side + the still-empty opposing side; match lobbies (already
          accepted, still filling) show BOTH sides' real rosters. */}
      {c.team_size > 1 && (
        <p className="mt-1.5 text-[11px] leading-relaxed">
          <span className="font-bold text-sky-300">Team A {c.team_a_roster.length}/{c.team_size}</span>
          <span className="text-[var(--dim)]"> — {c.team_a_roster.map((e) => e.player.name).join(", ") || c.creator.name}</span>
          <span className="font-bold text-rose-300"> • Team B {c.is_match_lobby ? c.team_b_roster.length : 0}/{c.team_size}</span>
          <span className="text-[var(--dim)]"> — {c.is_match_lobby ? (c.team_b_roster.map((e) => e.player.name).join(", ") || L(lang, "စောင့်နေဆဲ…", "Waiting…")) : L(lang, "စောင့်နေဆဲ…", "Waiting…")}</span>
        </p>
      )}
      {c.is_match_lobby && (
        <p className="mt-1.5 inline-block rounded-full bg-sky-400/15 px-2.5 py-1 text-[11px] font-bold text-sky-200">
          🚪 {L(lang, "Lobby ပွင့်နေဆဲ — လူ မစုံသေးပါ၊ ကြိုက်တဲ့ဘက် ဝင်လို့ရပါတယ်", "Lobby still open — not full yet, join either side")}
        </p>
      )}
      {/* Batch 37: the full rules no longer render on list cards (they
          cluttered the board) — they still show in the lobby room /
          challenge detail. In their place, a looping "waiting" motion
          strip: flipping hourglass + bouncing dots (CSS in theme.css). */}
      <p className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-amber-300" aria-hidden="true">
        <span className="wait-hourglass">⌛</span>
        <span>{L(lang, "ပြိုင်ဘက် စောင့်နေပါတယ်", "Waiting for an opponent")}</span>
        <span className="wait-dot">●</span>
        <span className="wait-dot" style={{ animationDelay: "0.2s" }}>●</span>
        <span className="wait-dot" style={{ animationDelay: "0.4s" }}>●</span>
      </p>
      {c.is_match_lobby ? (
        /* Batch 45 (corrected): a still-filling MATCH lobby — the way in
           is per-side OPEN slot joins (any signed-in player, no team
           needed). A player already inside gets Enter instead. */
        <>
          <div className="mt-2 flex gap-2">
            {me && (c.team_a_roster.some((e) => e.player.id === me.id) || c.team_b_roster.some((e) => e.player.id === me.id)) ? (
              <button type="button" className={`${btnPrimary} glow-cyan flex-1 py-2.5`} onClick={() => { if (c.match_id) openMatch(c.match_id); }}>
                ⚔️ {L(lang, "ပွဲထဲဝင်မယ်", "Enter match")}
              </button>
            ) : (
              <>
                {(["A", "B"] as const).map((side) => {
                  const roster = side === "A" ? c.team_a_roster : c.team_b_roster;
                  const full = roster.length >= c.team_size;
                  return (
                    <button key={side} type="button" className={`${btnPrimary} flex-1 py-2.5`} disabled={!me || full || joinSlotMut.isPending || myLobbies.length > 0}
                      aria-label={L(lang, `Team ${side} မှာ ဝင်မယ်`, `Join Team ${side}`)}
                      onClick={() => {
                        if (!me || !c.match_id) return;
                        if (me.balance < c.stake) {
                          toastError(L(lang, `ငွေလက်ကျန် မလုံလောက်ပါ (လက်ကျန် ${me.balance.toLocaleString()} coins) — Wallet မှာ အရင် ဝယ်ပါ`, `Insufficient balance (you have ${me.balance.toLocaleString()} coins) — top up in Wallet first`));
                          return;
                        }
                        joinSlotMut.mutate({ matchId: c.match_id, side });
                      }}>
                      🚪 Team {side} {full ? L(lang, "(ပြည့်)", "(full)") : L(lang, "ဝင်မယ်", "Join")}
                    </button>
                  );
                })}
                <button type="button" className={`${btnGhost} py-2.5`} onClick={() => { if (c.match_id) openMatch(c.match_id); }}>
                  👀 {L(lang, "ကြည့်မယ်", "View")}
                </button>
              </>
            )}
          </div>
          {!!me && myLobbies.length > 0 && !(c.team_a_roster.some((e) => e.player.id === me.id) || c.team_b_roster.some((e) => e.player.id === me.id)) && (
            <p className="mt-1.5 text-[11px] font-semibold text-amber-300">
              ⚠️ {L(lang, "ကိုယ့် lobby ဖွင့်ထားပါတယ် — အရင် ဖျက်ပါ", "You have an open lobby — delete it first")}
            </p>
          )}
        </>
      ) : (
        <>
          <div className="mt-2 flex gap-2">
            {me && c.creator.id === me.id ? (
              <>
                <button type="button" className={`${btnGhost} flex-1 py-2.5`} disabled={cancelMut.isPending} onClick={() => cancelMut.mutate(c.id)}>
                  🗑️ {L(lang, "ပွဲ Cancel ရန်", "Cancel match")}
                </button>
                <button type="button" className={`${btnPrimary} glow-cyan flex-1 py-2.5`} onClick={() => setLobbyId(c.id)}>
                  🚪 {L(lang, "Lobby ထဲ ဝင်ရန်", "Enter lobby")}
                </button>
              </>
            ) : (
              /* Batch 13 Add.3 (Item 9b): while the viewer holds an open
                 lobby of their own, Join on OTHER players' lobbies renders
                 DISABLED with the reason right under it (the server guard
                 stays the primary enforcement). */
              <button type="button" className={`${btnPrimary} flex-1`} disabled={!me || acceptMut.isPending || myLobbies.length > 0}
                onClick={() => {
                  // Not enough coins: say WHY in the banner instead of
                  // sending a request that can only fail.
                  if (me && me.balance < c.stake) {
                    toastError(L(lang, `ငွေလက်ကျန် မလုံလောက်ပါ (လက်ကျန် ${me.balance.toLocaleString()} coins) — Wallet မှာ အရင် ဝယ်ပါ`, `Insufficient balance (you have ${me.balance.toLocaleString()} coins) — top up in Wallet first`));
                    return;
                  }
                  acceptMut.mutate(c.id);
                }}>
                🚪 {L(lang, "ဝင်မယ်", "Join")}
              </button>
            )}
          </div>
          {!!me && c.creator.id !== me.id && myLobbies.length > 0 && (
            <p className="mt-1.5 text-[11px] font-semibold text-amber-300">
              ⚠️ {L(lang, "ကိုယ့် lobby ဖွင့်ထားပါတယ် — အရင် ဖျက်ပါ", "You have an open lobby — delete it first")}
            </p>
          )}
        </>
      )}
    </div>
  );

  return (
    <div className="relative">
      <ScreenBackdrop src={backdropArenaArt} opacity={0.4} />
      <div className="relative">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-[16px] font-extrabold">
          ⚔️ {L(lang, "လတ်တလော ပွဲစဉ်များ", "Latest matches")}
          <span className="rounded-full bg-emerald-400/20 px-2 py-0.5 text-[11px] font-bold text-emerald-300">
            Active {openCount}
          </span>
        </h2>
        {me && (
          <button type="button" className={btnPrimary} onClick={() => { if (!showCreate) { resetWizard(); setDirectTarget(null); } else setDirectTarget(null); setShowCreate(!showCreate); }}>
            {showCreate ? "✕" : `+ ${L(lang, "ပွဲထောင်မည်", "New")}`}
          </button>
        )}
      </div>
      {settings.banned_heroes && (
        <p className="mt-2 rounded-lg border border-red-400/30 bg-red-400/10 p-2 text-red-200">
          🚫 {L(lang, "Ban ထားသော Hero များ", "Banned heroes")}: {settings.banned_heroes}
        </p>
      )}
      {msg && <p className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2">{msg}</p>}
      {!me && <p className="mt-2 text-[var(--dim)]">{L(lang, "ပွဲထောင် / လက်ခံရန် အကောင့် အရင် ဖွင့်ပါ (Home မှာ ရှိပါတယ်)။", "Create an account first (on Home) to post or accept challenges.")}</p>}

      {showCreate && me && (
        <div className={`${cardCls} mt-3`}>
          <p className="font-bold">{L(lang, "Challenge အသစ် ထောင်ရန်", "Create challenge")}</p>
          {/* Batch 13 Add.3 (Item 10): directed-mode banner — who is
              being challenged, that the size is fixed at 1v1, and a way
              out that returns the wizard to a normal public run. */}
          {directTarget && (
            <div className="mt-2 flex items-center gap-2 rounded-xl border border-fuchsia-400/40 bg-fuchsia-400/10 p-2.5">
              <p className="min-w-0 flex-1 text-[12px] font-bold text-fuchsia-200">
                ⚔️ {L(lang, `${directTarget.name} ကို တိုက်ရိုက် 1v1 စိန်ခေါ်နေပါတယ် — size က 1v1 ပုံသေ ပါ၊ ဒီ challenge ကို ${directTarget.name} ပဲ လက်ခံနိုင်ပါတယ်`, `Direct 1v1 challenge to ${directTarget.name} — size is fixed at 1v1, and only ${directTarget.name} can accept it`)}
              </p>
              <button type="button" className={`${btnGhost} shrink-0 px-2 py-1 text-[11px]`}
                onClick={() => { setDirectTarget(null); resetWizard(); }}>
                {L(lang, "ဖျက်", "Cancel")}
              </button>
            </div>
          )}
          {/* Favorites are hidden in directed mode — a favorite could
              carry a non-1 size, and directed size is FIXED at 1. */}
          {saved.data && saved.data.rules.length > 0 && !directTarget && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              <span className="text-[var(--dim)]">⭐ {L(lang, "သိမ်းထားသော ပုံစံ", "Saved")}:</span>
              {saved.data.rules.map((r) => (
                <button key={r.id} type="button" className="rounded-full border border-amber-400/50 px-2 py-0.5 text-amber-300"
                  onClick={() => {
                    setArena(r.arena as "1v1" | "classic" | "brawl");
                    // Coupling guard: a favorite saved before Batch 6
                    // with a now-illegal combo keeps its arena but the
                    // size must be re-picked from the legal set.
                    if (!sizesForArena(r.arena).includes(r.team_size)) {
                      setSize(null);
                      setRule(null);
                      setStep(1);
                      setMsg(L(lang, "ဒီ favorite ရဲ့ size က အခု mode နဲ့ မကိုက်တော့ပါ — size ပြန်ရွေးပါ", "This favorite's size no longer fits its mode — pick the size again"));
                      return;
                    }
                    setSize(r.team_size);
                    // Brawl favorite (Batch 10): Brawl has no hero
                    // rule (fixed "any") — never apply a stored hero rule;
                    // the wizard auto-stamps it and goes to the stake step.
                    if (r.arena === "brawl") { setRule(null); setSameHero(""); setStep(4); return; }
                    // Hero-rule × size guard (Batch 7 B): a favorite whose
                    // hero rule is illegal at its own size (e.g. Same Hero
                    // saved at 3v3, or Any Hero at 1v1) is NOT applied —
                    // the wizard stays on the hero-rule step with the same
                    // notice pattern as the size-change reset.
                    if (HERO_RULES.some((x) => x.id === heroRuleBase(r.hero_rule)) && !isHeroRuleValidForSize(r.hero_rule, r.team_size)) {
                      setRule(null);
                      setSameHero("");
                      setStep(3);
                      setMsg(L(lang,
                        `${heroRuleLabel(lang, r.hero_rule)} က size ${r.team_size}v${r.team_size} မှာ မရှိပါ — Hero role ပြန်ရွေးပါ`,
                        `${heroRuleLabel(lang, r.hero_rule)} is not available at ${r.team_size}v${r.team_size} — pick the hero role again`));
                      return;
                    }
                    // Favorites keep arena/size/hero_rule only — any rule
                    // text stored on them is ignored: rules always come
                    // from the (mode × size) fixed list, stamped server-side.
                    if (r.hero_rule === "same" || r.hero_rule === "same_hero") { setRule("same"); setSameHero(""); setStep(4); }
                    else if (r.hero_rule.startsWith("same:")) { setRule("same"); setSameHero(r.hero_rule.slice(5)); setStep(4); }
                    // Removed rules (open / random / tank / …) are NOT
                    // applied — the wizard stays on the hero-rule step so
                    // the player picks a current rule instead.
                    else if (HERO_RULES.some((x) => x.id === r.hero_rule)) { setRule(r.hero_rule); setStep(4); }
                    else setStep(3);
                  }}>
                  {r.name}
                </button>
              ))}
            </div>
          )}
          {/* Strictly sequential wizard: 1 size → 2 mode → 3 hero rule →
              4 stake. A chip shows its VALUE only once picked; future steps
              are locked (🔒, dimmed, not tappable) until every step before
              them is complete. Completed chips stay tappable to edit. */}
          <div className="mt-3 flex gap-1.5" role="group" aria-label="Create steps">
            {[
              { n: 1, my: "အရွယ်အစား", en: "Size", has: size !== null, val: size !== null ? `${size}v${size}` : "", unlocked: true },
              { n: 2, my: "Mode", en: "Mode", has: arena !== null, val: arena !== null ? arenaLabel(lang, arena) : "", unlocked: size !== null },
              { n: 3, my: "Hero Role", en: "Hero role", has: heroStepDone, val: heroStepDone ? heroRuleLabel(lang, heroRuleValue) : "", unlocked: size !== null && arena !== null },
              { n: 4, my: "ကြေး", en: "Stake", has: stakeText.trim() !== "", val: stakeText.trim() !== "" ? `🪙 ${stake}` : "", unlocked: picksDone },
            ].map((s) => (
              <button key={s.n} type="button" disabled={!s.unlocked} aria-disabled={!s.unlocked}
                onClick={() => { if (s.unlocked) setStep(s.n); }}
                className={`flex-1 rounded-lg px-1 py-1.5 ${!s.unlocked
                  ? "cursor-not-allowed border border-[var(--border)] bg-[var(--surface-alt)] opacity-45"
                  : `neon-btn ${step === s.n ? "glow-cyan bg-[#e9c767] text-[#03222e]" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}`}>
                <span className="block text-[10px] font-bold">{s.n}. {L(lang, s.my, s.en)}{!s.unlocked ? " 🔒" : ""}</span>
                <span className="block truncate text-[11px] font-semibold">{s.has ? s.val : L(lang, "မရွေးရသေး", "Not chosen")}</span>
              </button>
            ))}
          </div>

          {/* Directed mode: the size step is LOCKED at 1v1 — the panel
              shows who is being challenged instead of the size grid. */}
          {step === 1 && directTarget && (
            <div className="mt-3">
              <p className="font-bold">👥 {L(lang, "Team size", "Team size")} — 1v1 🔒</p>
              <p className="mt-1 text-[12px] text-[#f3d27a]">
                ⚔️ {L(lang, `တိုက်ရိုက် စိန်ခေါ်မှု — ${directTarget.name} အတွက် size က 1v1 ပုံသေ ပါ (ပြောင်းလို့ မရပါ)`, `Direct challenge — size is fixed at 1v1 for ${directTarget.name} (cannot change)`)}
              </p>
              <button type="button" className={`${btnPrimary} mt-2`} onClick={() => setStep(2)}>
                {L(lang, "ရှေ့ဆက်", "Next")} →
              </button>
            </div>
          )}

          {step === 1 && !directTarget && (
            <div className="mt-3">
              <p className="font-bold">👥 {L(lang, "Team size ရွေးပါ", "Choose team size")}</p>
              {arena === "1v1" && (
                <p className="mt-1 text-[11px] text-[#f3d27a]">{L(lang, "1v1 Room — 1v1 size ပဲ ရပါတယ်", "1v1 Room — only the 1v1 size exists")}</p>
              )}
              {arena === "classic" && (
                <p className="mt-1 text-[11px] text-[#f3d27a]">{L(lang, "Classic — 1v1 ကနေ 5v5 အထိ ရပါတယ်", "Classic — all sizes, 1v1 to 5v5")}</p>
              )}
              {arena === "brawl" && (
                <p className="mt-1 text-[11px] text-[#f3d27a]">{L(lang, "Brawl — 1v1 size ပဲ ရပါတယ်", "Brawl — only the 1v1 size exists")}</p>
              )}
              <div className="mt-2 grid grid-cols-3 gap-2 sm:grid-cols-5">
                {sizesForArena(arena).map((n) => (
                  <button key={n} type="button" onClick={() => pickSize(n)}
                    className={`neon-btn rounded-2xl px-2 py-4 text-center ${size === n ? "glow-magenta bg-fuchsia-500 text-white" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}>
                    <span className="block text-[20px]">{n === 1 ? "⚔️" : "👥"}</span>
                    <span className="mt-1 block text-[16px] font-extrabold">{n}v{n}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="mt-3">
              <p className="font-bold">🏟️ {L(lang, "Mode ရွေးပါ", "Choose mode")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Size 1v1 ဆိုရင် 1v1 Room / Classic / Brawl သုံးမျိုးလုံး ရပါတယ် — size 2v2–5v5 ဆိုရင် Classic ပဲ ရပါတယ်။", "At size 1v1 all three modes are available — 1v1 Room, Classic and Brawl; at sizes 2v2–5v5 only Classic is available.")}</p>
              <div className={`mt-2 grid gap-2 ${arenasForSize(size).length === 1 ? "grid-cols-1" : "grid-cols-3"}`}>
                {arenasForSize(size).map((a) => (
                  <button key={a.id} type="button" onClick={() => pickArena(a.id)} aria-pressed={arena === a.id}
                    className={`neon-btn relative overflow-hidden rounded-2xl text-left ${arena === a.id ? "glow-cyan ring-2 ring-[#e9c767]" : "border border-[var(--border)]"}`}>
                    <FitImg src={wizardArtSrc(settings, MODE_ART_SLOT[a.id]!, MODE_ART[a.id]!)} alt="" frameClassName={`w-full ${arenasForSize(size).length === 1 ? "h-36" : "h-28"}`} />
                    <span className="absolute inset-x-0 bottom-0 block bg-gradient-to-t from-black/85 via-black/40 to-transparent px-2 pb-1.5 pt-6">
                      <span className="block text-[15px] font-extrabold text-white drop-shadow">{a[lang === "en" ? "en" : "my"]}</span>
                      {a.id === "brawl" && <span className="block text-[11px] font-semibold text-[#f3d27a]">{heroRuleLabel(lang, BRAWL_HERO_RULE)}</span>}
                    </span>
                    {arena === a.id && <span className="absolute right-1.5 top-1.5 rounded-full bg-[#e9c767] px-1.5 text-[11px] font-extrabold text-[#03222e]">✓</span>}
                  </button>
                ))}
              </div>
              <button type="button" className={`${btnGhost} mt-2`} onClick={() => setStep(1)}>← {L(lang, "နောက်သို့", "Back")}</button>
            </div>
          )}

          {step === 3 && isBrawl && (
            <div className="mt-3">
              <p className="font-bold">🦸 {L(lang, "Hero Role", "Hero role")}</p>
              {/* Brawl (Batch 10): hero step auto-completed + locked — Brawl
                  has NO hero rule (Any Hero), so there is nothing to pick
                  here. The medallion is the same CSS tile the Any Hero
                  option uses — "any" has no image slot. */}
              <div className="mt-2 flex items-center gap-3 rounded-2xl border border-[#caa12f66] bg-[var(--surface-alt)] p-3">
                <span aria-hidden="true" className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full text-[26px]"
                  style={{
                    background: `radial-gradient(circle at 50% 38%, ${HERO_RULE_META["any"]!.color}33 0%, #0d1330 72%)`,
                    border: `2px solid ${HERO_RULE_META["any"]!.color}`,
                    boxShadow: `0 0 10px ${HERO_RULE_META["any"]!.color}55, inset 0 0 12px ${HERO_RULE_META["any"]!.color}44`,
                  }}>{HERO_RULE_META["any"]!.icon}</span>
                <div className="min-w-0">
                  <p className="text-[15px] font-extrabold">{heroRuleLabel(lang, BRAWL_HERO_RULE)} ✓</p>
                  <p className="text-[12px] text-[var(--dim)]">{L(lang, "Brawl မှာ Hero role မရှိပါ — Hero ရွေးတဲ့ အဆင့် မပါပါ၊ Any Hero အလိုအလျောက် သတ်မှတ်ပြီးသားပါ", "Brawl has no hero role — there is no hero-selection step, Any Hero is set automatically")}</p>
                </div>
              </div>
              <div className="mt-2 flex gap-2">
                <button type="button" className={btnGhost} onClick={() => setStep(2)}>← {L(lang, "နောက်သို့", "Back")}</button>
                <button type="button" className={`${btnPrimary} flex-1`} onClick={() => setStep(4)}>{L(lang, "ရှေ့ဆက်", "Next")} →</button>
              </div>
            </div>
          )}

          {step === 3 && !isBrawl && (
            <div className="mt-3">
              <p className="font-bold">🦸 {L(lang, "Hero role ရွေးပါ", "Choose hero role")}</p>
              <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                {heroRulesForSize(size).map((r) => {
                  const meta = HERO_RULE_META[r.id];
                  const artSlot = ROLE_ART_SLOT[r.id];
                  const art = artSlot ? wizardArtSrc(settings, artSlot, ROLE_ART[r.id]!) : undefined;
                  const on = rule === r.id;
                  return (
                    <button key={r.id} type="button" aria-pressed={on} onClick={() => pickRule(r.id)}
                      className={`neon-btn rounded-2xl px-2 py-3 text-center ${on ? "text-[#0b0e1a]" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}
                      style={on ? { background: meta?.color ?? "#e9c767" } : undefined}>
                      {art ? (
                        <FitImg src={art} alt="" frameClassName="mx-auto h-16 w-16 rounded-full" />
                      ) : (
                        /* Same Hero / Any Hero / Discuss have no supplied
                           medallion art — a CSS medallion tile in the same
                           visual family (dark disc, colored ring, glow). */
                        <span aria-hidden="true" className="mx-auto flex h-16 w-16 items-center justify-center rounded-full text-[26px]"
                          style={{
                            background: `radial-gradient(circle at 50% 38%, ${meta?.color ?? "#e9c767"}33 0%, #0d1330 72%)`,
                            border: `2px solid ${meta?.color ?? "#e9c767"}`,
                            boxShadow: `0 0 10px ${meta?.color ?? "#e9c767"}55, inset 0 0 12px ${meta?.color ?? "#e9c767"}44`,
                          }}>{meta?.icon}</span>
                      )}
                      <span className="mt-1 block text-[13px] font-extrabold">{L(lang, r.my, r.en)}</span>
                    </button>
                  );
                })}
              </div>
              {rule === "same" && (
                <label className="mt-2 block">
                  <span className="text-[var(--dim)]">{L(lang, "Same Hero — Hero နာမည် ရေးရပါမယ် (မဖြစ်မနေ)", "Same Hero — hero name (required)")}</span>
                  <input aria-label="Same hero name" className={inputCls} value={sameHero} onChange={(e) => setSameHero(e.target.value)}
                    placeholder={L(lang, "Hero နာမည် ရိုက်ပါ", "Type hero name")} />
                </label>
              )}
              {rule === "discuss" && (
                <p className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] p-2 text-[12px]">{L(lang, "Hero ကို Chatbox မှာ ဆွေးနွေးရွေးပါ — ပွဲစရင် Match Room chat မှာ နှစ်ဖက် ဆွေးနွေးရွေးရပါမယ်", "Hero ကို Chatbox မှာ ဆွေးနွေးရွေးပါ — agree on heroes in the Match Room chat")}</p>
              )}
              {rule === "any" && (
                <p className="mt-2 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] p-2 text-[12px]">{L(lang, "Any Hero — Hero ကန့်သတ်ချက် မရှိပါ၊ ကြိုက်ရာ Hero ရွေးနိုင်ပါတယ်", "Any Hero — no hero restriction, pick any hero")}</p>
              )}
              <div className="mt-2 flex gap-2">
                <button type="button" className={btnGhost} onClick={() => setStep(2)}>← {L(lang, "နောက်သို့", "Back")}</button>
                <button type="button" className={`${btnPrimary} flex-1`} disabled={!heroStepDone} onClick={() => setStep(4)}>{L(lang, "ရှေ့ဆက်", "Next")} →</button>
              </div>
            </div>
          )}

          {step === 4 && (
          <div className="mt-3 grid gap-2">
            <label className="block">
              <span className="text-[var(--dim)]">{L(lang, "လောင်းကြေး (coins)", "Stake (coins)")} — {L(lang, "လက်ကျန်", "Balance")}: 🪙 {me.balance}</span>
              <input aria-label="Stake" type="number" min={minStake} className={inputCls} value={stakeText}
                onChange={(e) => setStakeText(e.target.value)}
                placeholder={L(lang, `အနည်းဆုံး ${minStake.toLocaleString()} coins`, `Minimum ${minStake.toLocaleString()} coins`)} />
              <span className="mt-0.5 block text-[11px] text-[var(--dim)]">
                {L(lang, `အနည်းဆုံး ${minStake.toLocaleString()} coins (Admin သတ်မှတ်ထား)`, `Minimum ${minStake.toLocaleString()} coins (set by Admin)`)}
              </span>
              {/* Live reason — always visible while the stake is invalid,
                  so a disabled create button never leaves the user guessing. */}
              {!stakeValid && stake <= myBalance && (
                <span className="mt-0.5 block text-[12px] font-semibold text-[#fb7185]">
                  ⚠️ {L(lang, `အနည်းဆုံး ${minStake.toLocaleString()} coins လောင်းရပါမယ်`, `You must stake at least ${minStake.toLocaleString()} coins`)}
                </span>
              )}
              {!stakeValid && stake > myBalance && (
                <span className="mt-0.5 block text-[12px] font-semibold text-[#fb7185]">
                  ⚠️ {L(lang, `ငွေလက်ကျန် မလုံလောက်ပါ (လက်ကျန် ${myBalance.toLocaleString()} coins) — Wallet မှာ အရင် ဝယ်ပါ`, `Insufficient balance (you have ${myBalance.toLocaleString()} coins) — top up in Wallet first`)}
                </span>
              )}
            </label>
            {preview.data && (
              <div className="rounded-lg bg-[var(--surface-alt)] p-2 text-[12px]">
                {(size ?? 1) > 1 ? (
                  <>
                    <p>🪙 {L(lang, "ဝင်ကြေး (တစ်ယောက်)", "Entry (per player)")}: <b>{stake}</b> × {2 * (size ?? 1)} {L(lang, "ယောက်", "players")} = 🎯 Pot: <b>{preview.data.pot}</b></p>
                    <p>Platform fee ({preview.data.fee_label}): <b className="text-amber-300">{preview.data.fee_amount}</b> • 🏆 {L(lang, "နိုင်တဲ့အသင်းသား တစ်ယောက်", "Each winning player gets")}: <b className="text-emerald-300">{preview.data.per_winner_share}</b> coins
                      {preview.data.referral_example > 0 && <span className="text-[var(--dim)]"> • Referral commission ဥပမာ: {preview.data.referral_example}</span>}
                    </p>
                  </>
                ) : (
                  <>
                    <p>🪙 Pot (နှစ်ဖက်): <b>{preview.data.pot}</b> • Platform fee ({preview.data.fee_label}): <b className="text-amber-300">{preview.data.fee_amount}</b></p>
                    <p>🏆 {L(lang, "နိုင်ရင် ရမည်", "Winner gets")}: <b className="text-emerald-300">{preview.data.payout}</b> coins
                      {preview.data.referral_example > 0 && <span className="text-[var(--dim)]"> • Referral commission ဥပမာ: {preview.data.referral_example}</span>}
                    </p>
                  </>
                )}
                <p className="text-[var(--dim)]">{L(lang, "Fee ကို match စတာနဲ့ lock လုပ်ပြီး ပြောင်းလို့ မရတော့ပါ။", "The fee locks when the match starts and cannot change afterwards.")}</p>
                <p className="text-[var(--dim)]">{L(lang, "⭐ တကယ့် Fee ဟာ ကစားသမား တစ်ယောက်ချင်းစီရဲ့ VIP အဆင့် (လွန်ခဲ့တဲ့ ၇ ရက်အတွင်း ဆော့ပြီး ပွဲအရေအတွက်) အလိုက် ကွဲပြားနိုင်ပြီး ပွဲစတဲ့အချိန်မှာ အတည်ပြုပါတယ် — အထက်ပါ preview ဟာ အခြေခံနှုန်း ခန့်မှန်းချက်သာ ဖြစ်ပါတယ်။", "⭐ The real fee is charged per player at their own VIP rate (matches played in the last 7 days) and is locked when the match starts — the preview above is the base-rate estimate.")}</p>
              </div>
            )}
            {/* Batch 36: the full fixed-rules list is NO LONGER shown
                at creation. Until the player has answered the prompt
                once, step 4 shows only the small question; after that,
                just a one-line note with a link to the Rules page (the
                full rules also stay readable inside a match room). */}
            {!rulesAcked ? (
              <div className="rounded-xl border border-[#caa12f66] bg-[#e9c767]/10 p-3">
                <p className="text-[14px] font-extrabold">📜 {L(lang, "စည်းကမ်းတွေ ဖတ်ပြီးပြီလား, နားလည်ပြီးသားလား?", "Have you read the rules? Do you understand them?")}</p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className={`${btnPrimary} flex-1`} disabled={ackMut.isPending} onClick={() => ackMut.mutate()}>
                    ✅ {L(lang, "ဖတ်ပြီးပြီ", "Yes, I've read them")}
                  </button>
                  <button type="button" className={`${btnGhost} flex-1`} onClick={() => openRules()}>
                    📜 {L(lang, "မဖတ်ရသေးဘူး", "Not yet")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-[var(--dim)]">🔒 {L(lang, "ပုံသေ စည်းကမ်း — Admin သတ်မှတ်ထား", "Fixed rules — set by Admin")}</span>
                <button type="button" className="ml-auto shrink-0 font-bold text-[#f3d27a] underline" onClick={() => openRules()}>
                  📜 {L(lang, "စည်းကမ်း ကြည့်ရန်", "View the rules")}
                </button>
              </div>
            )}
            <label className={`flex items-center gap-2 ${wizardComplete ? "" : "opacity-50"}`}>
              <input type="checkbox" checked={saveFav} disabled={!wizardComplete} onChange={(e) => setSaveFav(e.target.checked)} />
              <span>⭐ {L(lang, "ဒီပုံစံကို သိမ်းထားမည်", "Save as favorite")}</span>
              {saveFav && (
                <input aria-label="Favorite name" {...FIELDS.saveRule.name} className={`${inputCls} flex-1`} value={favName} onChange={(e) => { setFavName(e.target.value); if (e.target.value.trim()) setFavNameError(""); }} placeholder={L(lang, "အမည်", "Name")} />
              )}
            </label>
            {saveFav && favNameError && <p className="text-[11px] font-semibold text-[#fb7185]">⚠️ {favNameError}</p>}
            <div className="flex gap-2">
              <button type="button" className={btnGhost} onClick={() => setStep(3)}>← {L(lang, "နောက်သို့", "Back")}</button>
              <button type="button" className={`${btnPrimary} flex-1`} disabled={!wizardComplete || !rulesAcked || createMut.isPending} onClick={() => createMut.mutate()}>
                🏟️ {L(lang, "Lobby ထောင်မယ်", "Create lobby")}
              </button>
            </div>
          </div>
          )}
        </div>
      )}

      {/* My open lobbies — challenges I created that nobody has accepted
          yet. They are NOT repeated on the open board below. */}
      <SectionTitle>👤 {L(lang, "ကိုယ်ထောင်ထားသော ပွဲ", "My lobbies")}</SectionTitle>
      {!me ? (
        <p className="text-[var(--dim)]">{L(lang, "အကောင့် အရင် ဖွင့်ပါ — ကိုယ်ထောင်ထားသော ပွဲတွေ ဒီမှာ ပေါ်ပါမယ်။", "Create an account first — your open lobbies will appear here.")}</p>
      ) : myLobbies.length === 0 ? (
        <p className="text-[var(--dim)]">{L(lang, "ကိုယ်ထောင်ထားသော ပွဲ မရှိသေးပါ — တစ်ကြိမ်မှာ lobby တစ်ခု ပဲ ထောင်လို့ရပါတယ်။ အပေါ်က \"+ ပွဲထောင်မည်\" ကနေ ထောင်ပါ။", "You have no open lobby — you can hold only ONE open lobby at a time. Create one with \"+ New\" above.")}</p>
      ) : (
        <div className="grid gap-3">
          {myLobbies.map((c) => boardCard(c))}
        </div>
      )}

      {/* My matches — Section 1: accepted, waiting to start */}
      <SectionTitle>✅ {L(lang, "လက်ခံထားသောပွဲစဉ်", "Accepted matches")}</SectionTitle>
      {!me ? (
        <p className="text-[var(--dim)]">{L(lang, "အကောင့် အရင် ဖွင့်ပါ — လက်ခံထားသောပွဲတွေ ဒီမှာ ပေါ်ပါမယ်။", "Create an account first — your accepted matches will appear here.")}</p>
      ) : myAccepted.length === 0 ? (
        <p className="text-[var(--dim)]">{L(lang, "လက်ခံထားသောပွဲ မရှိသေးပါ။", "No accepted matches yet.")}</p>
      ) : (
        <div className="grid gap-2">
          {myAccepted.map((m) => (
            <div key={m.id} className={cardCls}>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-[#f3d27a]">{m.code}</span>
                <StatusChip status={m.status} />
                <span className="ml-auto text-[11px] text-[var(--dim)]">{fmtDate(m.created_at)}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <RoleArtImg heroRule={m.hero_rule} settings={settings} size={32} />
                <p className="text-[15px] font-extrabold">{matchDescriptor(lang, m)}</p>
              </div>
              <p className="font-bold">
                {m.player_a.name} <span className="text-fuchsia-400">VS</span> {m.player_b.name}
              </p>
              <p className="text-[11px] text-[var(--dim)]">🪙 {m.stake} • 🏆 {m.payout_preview}</p>
              <button type="button" className={`${btnPrimary} glow-cyan mt-2 w-full py-2.5 text-[14px]`}
                onClick={() => openMatch(m.id)}>
                ⚔️ {L(lang, "ပွဲထဲဝင်မယ်", "Enter match")}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* My matches — Section 2: being played now */}
      <SectionTitle>🔴 {L(lang, "ကစားနေသောပွဲစဉ်", "Matches being played")}</SectionTitle>
      {!me ? (
        <p className="text-[var(--dim)]">{L(lang, "အကောင့် အရင် ဖွင့်ပါ — ကစားနေသောပွဲတွေ ဒီမှာ ပေါ်ပါမယ်။", "Create an account first — your live matches will appear here.")}</p>
      ) : myPlaying.length === 0 ? (
        <p className="text-[var(--dim)]">{L(lang, "ကစားနေသောပွဲ မရှိသေးပါ။", "No matches being played right now.")}</p>
      ) : (
        <div className="grid gap-2">
          {myPlaying.map((m) => (
            <div key={m.id} className={`${cardCls} battle-card relative overflow-hidden`}>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-[#f3d27a]">{m.code}</span>
                <StatusChip status={m.status} />
                <span className="ml-auto text-[11px] text-[var(--dim)]">{fmtDate(m.created_at)}</span>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <RoleArtImg heroRule={m.hero_rule} settings={settings} size={32} />
                <p className="text-[15px] font-extrabold">{matchDescriptor(lang, m)}</p>
              </div>
              {/* Batch 37: looping "fighting" motion — swords clash in
                  from both sides and the VS mark sparks while the card
                  sweeps with battle energy (CSS in theme.css). */}
              <p className="font-bold">
                {m.player_a.name}{" "}
                <span className="clash-a" aria-hidden="true">⚔️</span>{" "}
                <span className="spark-pop text-fuchsia-400">VS</span>{" "}
                <span className="clash-b" aria-hidden="true">⚔️</span>{" "}
                {m.player_b.name}
              </p>
              <p className="text-[11px] text-[var(--dim)]">🪙 {m.stake} • 🏆 {m.payout_preview}</p>
              <button type="button" className={`${btnPrimary} glow-cyan mt-2 w-full py-2.5 text-[14px]`}
                onClick={() => openMatch(m.id)}>
                ⚔️ {L(lang, "ပွဲထဲဝင်မယ်", "Enter match")}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Section 3: not yet played — the open challenge board */}
      <SectionTitle>🕓 {L(lang, "မကစားရသေးသောပွဲစဉ်", "Not yet played")}</SectionTitle>
      <p className="-mt-1 text-[11px] text-[var(--dim)]">{L(lang, "ပြိုင်ဘက် စောင့်နေသော Challenge များ နဲ့ လူ မစုံသေးတဲ့ Lobby များ — ကြိုက်တဲ့ဘက်ကနေ ဝင်လို့ရပါတယ်။", "Challenges waiting for an opponent, plus lobbies still filling — join from either side.")}</p>

      {/* Filters */}
      <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <ThemedSelect label="Filter arena" value={fArena} onChange={(v) => {
          setFArena(v);
          // Filter coupling mirrors creation: a size the chosen mode
          // cannot have is reset to "all" instead of filtering to empty.
          const allowed = v === "all" ? [1, 2, 3, 4, 5] : sizesForArena(v);
          if (fSize !== 0 && !allowed.includes(fSize)) setFSize(0);
        }}
          options={[{ value: "all", label: L(lang, "Mode အားလုံး", "All modes") }, ...arenaOptions(lang, fSize === 0 ? null : fSize)]} />
        <ThemedSelect label="Filter team size" value={fSize} onChange={(v) => {
          const n = Number(v);
          setFSize(n);
          // Filter matrix mirror: at sizes 2–5 only Classic exists, so a
          // 1v1 Room / Brawl arena filter cannot stay selected there.
          if (n >= 2 && (fArena === "1v1" || fArena === "brawl")) setFArena("all");
        }}
          options={[{ value: 0, label: L(lang, "လူ အားလုံး", "All sizes") },
            ...(fArena === "all" ? [1, 2, 3, 4, 5] : sizesForArena(fArena)).map((n) => ({ value: n, label: `${n}v${n}` }))]} />
        <ThemedSelect label="Filter hero role" value={fRule} onChange={(v) => setFRule(v)}
          options={[{ value: "all", label: L(lang, "Hero role အားလုံး", "All hero roles") }, ...heroRuleOptions(lang)]} />
        <ThemedSelect label="Filter max stake" value={fStake} onChange={(v) => setFStake(Number(v))}
          options={[
            { value: 0, label: L(lang, "Coin အားလုံး", "Any stake") },
            { value: 200, label: "≤ 200" },
            { value: 500, label: "≤ 500" },
            { value: 1000, label: "≤ 1,000" },
            { value: 5000, label: "≤ 5,000" },
          ]} />
      </div>

      <div className="stagger mt-3 grid gap-3">
        {board.isPending && <p className="text-[var(--dim)]">Loading…</p>}
        {board.data && boardOthers.length === 0 && (
          <p className="text-[var(--dim)]">{L(lang, "Open challenge မရှိသေးပါ။ ပထမဆုံး ထောင်လိုက်ပါ။", "No open challenges yet. Post the first one.")}</p>
        )}
        {boardOthers.map((c) => boardCard(c))}
      </div>

      {/* Lobby room for my own OPEN lobby — opened by "🚪 Lobby ထဲ
          ဝင်ရန်" on the lobby card. The descriptor is the headline;
          the creator's slot is filled and every other slot is a
          waiting placeholder. Data comes from the same board /
          my-matches polls, so the moment someone accepts, this panel
          flips to the match and offers the Match Room. Cancel here is
          the same cancelChallenge action as the card button — and it
          exists ONLY while the lobby is still open: once accepted,
          the challenge leaves the open board, this panel shows the
          match instead, and the server rejects cancelChallenge. */}
      {lobbyId !== null && (
        <div className="fixed inset-0 z-40 overflow-y-auto bg-[#070b1e]/95 p-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
          <div className="mx-auto w-full max-w-3xl">
            <div className="flex items-center gap-2 py-2">
              <button type="button" className={btnGhost} onClick={() => setLobbyId(null)} aria-label="Back">
                <Icon d={I.back} className="h-4 w-4" />
              </button>
              <p className="flex-1 font-extrabold">🚪 {L(lang, "Lobby", "Lobby")}</p>
              {lobbyChallenge && <StatusChip status={lobbyChallenge.status} />}
            </div>
            {lobbyChallenge ? (
              <>
                <div className="flex items-center gap-2">
                  <RoleArtImg heroRule={lobbyChallenge.hero_rule} settings={settings} size={40} />
                  <p className="text-[20px] font-extrabold">{matchDescriptor(lang, lobbyChallenge)}</p>
                </div>
                {!!lobbyChallenge.invited_player_id && me && lobbyChallenge.invited_player_id === me.id && (
                  <p className="mt-1 inline-block rounded-full bg-fuchsia-500/20 px-2.5 py-1 text-[11px] font-bold text-fuchsia-200">
                    📩 {L(lang, "သင့်ကို တိုက်ရိုက် စိန်ခေါ်ထားပါတယ် — သင်ပဲ လက်ခံနိုင်ပါတယ်", "Directed at you — only you can accept")}
                  </p>
                )}
                <p className="mt-1 text-[12px] text-[var(--dim)]">
                  🪙 {L(lang, "ဝင်ကြေး (တစ်ယောက်)", "Entry (per player)")}: <b className="text-amber-300">{lobbyChallenge.stake}</b> • 🎯 Pot: <b>{lobbyChallenge.pot}</b> • Fee: {lobbyChallenge.fee_amount} ({lobbyChallenge.fee_label}) • <span className="text-emerald-300">🏆 {lobbyChallenge.team_size > 1 ? L(lang, "နိုင်ရင် တစ်ယောက်", "Each winner gets") : L(lang, "နိုင်ရင်", "Winner gets")} {lobbyChallenge.payout_preview}</span>
                </p>
                {lobbyChallenge.custom_rules && <p className="mt-2 whitespace-pre-line rounded-lg bg-[var(--surface-alt)] p-2 text-[12px]">📜 {lobbyChallenge.custom_rules}</p>}
                <div className="mt-3 grid grid-cols-2 gap-2">
                  {[0, 1].map((side) => (
                    <div key={side} className="grid content-start gap-2">
                      <p className="text-center text-[11px] font-bold text-[var(--dim)]">
                        {side === 0
                          ? `Team A • ${lobbyChallenge.team_size > 1 ? lobbyChallenge.team_a_roster.length : 1}/${lobbyChallenge.team_size}`
                          : `Team B • 0/${lobbyChallenge.team_size}`}
                      </p>
                      {Array.from({ length: lobbyChallenge.team_size }, (_, i) => {
                        // Batch 45: a creator-side slot already filled by
                        // a team member (roster index = slot index,
                        // leader first) — shown with their real profile
                        // so everyone watching the open lobby sees who
                        // is in; the board poll keeps this live while
                        // the lobby fills.
                        const member = side === 0 && i > 0 ? lobbyChallenge.team_a_roster[i] : undefined;
                        return member ? (
                          <div key={i} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5 text-center">
                            <div className="flex justify-center"><PlayerAvatar id={member.player.id} name={member.player.name} color={member.player.avatar_color} size={44} imageUrl={member.player.avatar_url} meId={me?.id} /></div>
                            <p className="mt-1 flex items-center justify-center gap-1.5 font-bold">
                              <PlayerName id={member.player.id} name={member.player.name} meId={me?.id} className="truncate" />
                              <PresenceDot online={member.player.is_online} />
                            </p>
                            {member.player.game_name && <p className="truncate text-[11px] font-semibold text-[#f3d27a]">🎮 {member.player.game_name}</p>}
                            <p className="text-[11px] text-[var(--dim)]">ID {member.player.mlbb_id || "—"} ({member.player.server_id || "—"})</p>
                          </div>
                        ) : side === 0 && i === 0 ? (
                          <div key={i} className="rounded-xl border border-[#caa12f66] bg-[var(--surface-alt)] p-2.5 text-center">
                            <div className="flex justify-center"><PlayerAvatar id={lobbyChallenge.creator.id} name={lobbyChallenge.creator.name} color={lobbyChallenge.creator.avatar_color} size={44} imageUrl={lobbyChallenge.creator.avatar_url} meId={me?.id} /></div>
                            <p className="mt-1 flex items-center justify-center gap-1.5 font-bold">
                              <PlayerName id={lobbyChallenge.creator.id} name={lobbyChallenge.creator.name} meId={me?.id} className="truncate" />
                              <PresenceDot online={lobbyChallenge.creator.is_online} />
                            </p>
                            {lobbyChallenge.creator.game_name && <p className="truncate text-[11px] font-semibold text-[#f3d27a]">🎮 {lobbyChallenge.creator.game_name}</p>}
                            <p className="text-[11px] text-[var(--dim)]">ID {lobbyChallenge.creator.mlbb_id || "—"} ({lobbyChallenge.creator.server_id || "—"})</p>
                            <p className="text-[11px] text-[#f3d27a]">{L(lang, "Lobby ထောင်သူ", "Lobby creator")}</p>
                            {me && lobbyChallenge.creator.id !== me.id && (
                              <div className="mt-2">
                                <FriendButton lang={lang} meId={me.id} targetId={lobbyChallenge.creator.id}
                                  state={lobbyChallenge.creator_friend_state}
                                  onChanged={() => { qc.invalidateQueries({ queryKey: ["challenges"] }); qc.invalidateQueries({ queryKey: ["friends", me.id] }); }} />
                              </div>
                            )}
                          </div>
                        ) : (
                          <div key={i} className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-2.5 text-center opacity-70">
                            <div className="flex justify-center"><span className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--surface-alt)] text-[18px]">👤</span></div>
                            <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "စောင့်နေဆဲ…", "Waiting…")}</p>
                            {/* Directed challenges (Item 10) never show the
                                invite tile — the slot is reserved for the
                                one invited friend. */}
                            {me && lobbyChallenge.creator.id === me.id && lobbyChallenge.status === "open" && !lobbyChallenge.invited_player_id && (
                              <button type="button" className={`${btnGhost} mt-2 w-full py-1.5 text-[12px]`} onClick={() => setShowLobbyInvite(true)}>
                                📩 {L(lang, "သူငယ်ချင်းအား ဖိတ်ခေါ်မည်", "Invite a friend")}
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-center text-[12px] text-[var(--dim)]">👥 {lobbyChallenge.team_size > 1 ? lobbyChallenge.team_a_roster.length : 1}/{2 * lobbyChallenge.team_size} — {L(lang, "ပြိုင်ဘက် ဝင်လာတာကို စောင့်နေပါတယ်…", "Waiting for an opponent to join…")}</p>
                {me && lobbyChallenge.creator.id === me.id ? (
                  <button type="button" className={`${btnDanger} mt-3 w-full py-2.5`} disabled={cancelMut.isPending}
                    onClick={() => { cancelMut.mutate(lobbyChallenge.id); setLobbyId(null); }}>
                    🗑️ {L(lang, "ပွဲ Cancel ရန်", "Cancel match")}
                  </button>
                ) : (
                  <>
                    {/* Item 9b: Join disabled with the reason shown while
                        the viewer holds their own open lobby. */}
                    <button type="button" className={`${btnPrimary} mt-3 w-full py-2.5`} disabled={!me || acceptMut.isPending || myLobbies.length > 0}
                      onClick={() => {
                        if (!me) return;
                        if (me.balance < lobbyChallenge.stake) {
                          toastError(L(lang, `ငွေလက်ကျန် မလုံလောက်ပါ (လက်ကျန် ${me.balance.toLocaleString()} coins) — Wallet မှာ အရင် ဝယ်ပါ`, `Insufficient balance (you have ${me.balance.toLocaleString()} coins) — top up in Wallet first`));
                          return;
                        }
                        acceptMut.mutate(lobbyChallenge.id);
                      }}>
                      🚪 {L(lang, "ဝင်မယ်", "Join")}
                    </button>
                    {me && myLobbies.length > 0 && (
                      <p className="mt-2 text-center text-[12px] font-semibold text-amber-300">
                        ⚠️ {L(lang, "ကိုယ့် lobby ဖွင့်ထားပါတယ် — အရင် ဖျက်ပါ", "You have an open lobby — delete it first")}
                      </p>
                    )}
                  </>
                )}
                {/* Friends invite SHEET (Batch 13) — opened by the empty
                    slots' invite tiles in this open-lobby overlay; each
                    "+" sends a challenge-targeted invite notification. */}
                {showLobbyInvite && me && lobbyChallenge.creator.id === me.id && (
                  <div className="fade-enter fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
                    role="dialog" aria-label={L(lang, "သူငယ်ချင်းအား ဖိတ်ခေါ်မည်", "Invite a friend")}>
                    <div className="pop-enter max-h-[82vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-[var(--border)] bg-[var(--surface)] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:rounded-2xl">
                      <div className="flex items-center gap-2">
                        <p className="flex-1 font-bold">📩 {L(lang, "သူငယ်ချင်းအား ဖိတ်ခေါ်မည်", "Invite a friend")}</p>
                        <button type="button" className={btnGhost} aria-label={L(lang, "ပိတ်မယ်", "Close")} onClick={() => setShowLobbyInvite(false)}>✕</button>
                      </div>
                      <div className="mt-2 grid gap-1.5">
                        {lobbyFriendsQ.isPending && <p className="text-[var(--dim)]">…</p>}
                        {!lobbyFriendsQ.isPending && (lobbyFriendsQ.data?.friends ?? []).length === 0 && (
                          <p className="text-[var(--dim)]">{L(lang, "သူငယ်ချင်း မရှိသေးပါ — Home မှာ နာမည် / MLBB ID နဲ့ ရှာပြီး Add Friend လုပ်ပါ", "No friends yet — search by name / MLBB ID on Home and Add Friend first")}</p>
                        )}
                        {(lobbyFriendsQ.data?.friends ?? []).map((f) => (
                          <div key={f.id} className="flex items-center gap-2 rounded-xl bg-[var(--surface-alt)] p-2">
                            <Avatar name={f.name} color={f.avatar_color} size={34} imageUrl={f.avatar_url} />
                            <div className="min-w-0 flex-1">
                              <p className="flex items-center gap-1.5 font-bold">
                                <span className="truncate">{f.name}</span>
                                <PresenceDot online={f.is_online} />
                              </p>
                              <p className="text-[11px] text-[var(--dim)]">ID {f.mlbb_id || "—"} ({f.server_id || "—"})</p>
                            </div>
                            <button type="button" className={`${btnPrimary} shrink-0 px-3 py-1.5 text-[15px] font-black`}
                              aria-label={L(lang, `${f.name} ကို ဖိတ်မယ်`, `Invite ${f.name}`)}
                              disabled={lobbyInviteMut.isPending}
                              onClick={() => lobbyInviteMut.mutate({ challengeId: lobbyChallenge.id, friendId: f.id })}>
                              +
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : lobbyMatch ? (
              <div className={`${cardCls} mt-3 text-center`}>
                <p className="text-[16px] font-extrabold text-emerald-300">✅ {L(lang, "ပြိုင်ဘက် ဝင်လာပါပြီ — Match စပါပြီ!", "An opponent joined — the match is on!")}</p>
                <div className="mt-2 flex items-center justify-center gap-2">
                  <RoleArtImg heroRule={lobbyMatch.hero_rule} settings={settings} size={36} />
                  <p className="text-[16px] font-extrabold">{matchDescriptor(lang, lobbyMatch)}</p>
                </div>
                <button type="button" className={`${btnPrimary} glow-cyan mt-3 w-full py-2.5 text-[14px]`}
                  onClick={() => { setLobbyId(null); openMatch(lobbyMatch.id); }}>
                  ⚔️ {L(lang, "Match Room ထဲ ဝင်ရန်", "Enter match room")}
                </button>
              </div>
            ) : (
              <div className={`${cardCls} mt-3 text-center`}>
                <p className="text-[var(--dim)]">{L(lang, "ဒီ lobby မရှိတော့ပါ", "This lobby is no longer available")}</p>
                <button type="button" className={`${btnGhost} mt-3`} onClick={() => setLobbyId(null)}>‹ {L(lang, "ပြန်သွားရန်", "Back")}</button>
              </div>
            )}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

/* ---------- Match Room ---------- */

function fileToB64(f: File): Promise<{ b64: string; mime: string }> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => {
      const s = String(r.result ?? "");
      resolve({ b64: s.split(",")[1] ?? "", mime: f.type || "image/png" });
    };
    r.onerror = reject;
    r.readAsDataURL(f);
  });
}

function MatchRoom({ lang, matchId, me, settings, back }: {
  lang: Lang;
  matchId: number;
  me: Player | null;
  settings: Settings | undefined;
  back: () => void;
}) {
  const qc = useQueryClient();
  const [chatText, setChatText] = useState("");
  // Batch 40: the result step offers win / lose plus a secondary
  // Dispute button (restored after Batch 36 removed it). Filing a
  // dispute always requires a reason + 1–10 screenshots, so an
  // accidental tap can never open one; mismatched results still open
  // a dispute automatically.
  const [myResult, setMyResult] = useState<"win" | "lose">("win");
  const [evidence, setEvidence] = useState<{ b64: string; mime: string } | null>(null);
  // Feature batch (item 3) + Batch 40: dispute screenshots (1–10) and
  // the required reason for submitDispute — shared by the result-step
  // inline form and the second-side filing form.
  const [disputeShots, setDisputeShots] = useState<{ b64: string; mime: string }[]>([]);
  const [disputeReason, setDisputeReason] = useState("");
  // Batch 40: whether the result card's inline dispute form is open.
  const [showResultDispute, setShowResultDispute] = useState(false);
  const [msg, setMsg] = useState("");
  const [voiceOn, setVoiceOn] = useState(false);
  const [muted, setMuted] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [remoteSpeaking, setRemoteSpeaking] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState("");
  const [connState, setConnState] = useState("idle");
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceRef = useRef<{ urls: string[]; username: string; credential: string }[]>([]);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const iceRestartRef = useRef(0);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const lastSignalRef = useRef(0);
  const voiceOnRef = useRef(false);
  const makingOfferRef = useRef(false);
  const politeRef = useRef(false);
  const [reportReason, setReportReason] = useState(REPORT_REASONS[0]!);
  const [reportDetail, setReportDetail] = useState("");
  const [reportShot, setReportShot] = useState<{ b64: string; mime: string } | null>(null);
  const [caseCode, setCaseCode] = useState("");
  // Batch 28: the auto-hold outcome of the last match-linked report
  // ("" until one is filed from this room / match detail).
  const [holdNote, setHoldNote] = useState("");
  // Kick (creator only, ready_check): the participant id whose inline
  // confirm step is open, or null. Invite: friends panel open/closed.
  const [kickTarget, setKickTarget] = useState<number | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [showInvite, setShowInvite] = useState(false);
  const now = useNow(1000);

  const q = useQuery({
    queryKey: ["match", matchId],
    queryFn: () => api.getMatch({ match_id: matchId, player_id: me?.id ?? 0 }),
    refetchInterval: 2000,
  });
  const m = q.data?.match ?? null;
  const isA = !!(m && me && m.player_a.id === me.id);
  const isB = !!(m && me && m.player_b.id === me.id);
  const isParticipant = isA || isB;
  const mySubmitted = m ? (isA ? m.a_result : isB ? m.b_result : "") : "";
  const startedMs = m?.started_at ? new Date(m.started_at).getTime() : 0;
  const unlockMs = q.data?.unlock_at ? new Date(q.data.unlock_at).getTime() : 0;
  // Render state comes ONLY from the getMatch payload — never from local
  // ready state. The server flips the match to "live" in the same write
  // that records the second Ready, so a_ready && b_ready alongside a
  // not-yet-updated "ready_check" status is only a frame the refetch has
  // not replaced yet: treat it as live (and refetch immediately, see the
  // effect below) so the room never shows the ready-deadline panel or the
  // wait-for-opponent copy once both sides are Ready.
  const bothReady = !!(m && m.a_ready && m.b_ready);
  const effectiveStatus = m && m.status === "ready_check" && bothReady ? "live" : (m?.status ?? null);
  // Result unlock is derived from the SERVER timestamp (unlock_at =
  // started_at + 6 min) against the 1-second tick, so the room flips to
  // the submission state at 00:00 on its own — no reload, no waiting for
  // the next poll — and agrees with the server's result_unlocked flag.
  const unlocked = !!m && (!!q.data?.result_unlocked || (unlockMs > 0 && now >= unlockMs));

  // Batch 45: join-event lines — diff each getMatch poll's locked
  // participant set against the previous poll; a NEW participant
  // produces a "… က Team X မှာ ဝင်သွားပြီ" line so everyone in the
  // room (hosts included) sees joins as they happen while the lobby
  // is still filling. The first payload for a match only seeds the
  // ref (no burst of lines for people who were already in).
  const [joinEvents, setJoinEvents] = useState<{ key: number; text: string }[]>([]);
  const prevPartsRef = useRef<{ matchId: number; ids: Set<number> } | null>(null);
  const joinKeyRef = useRef(0);
  useEffect(() => {
    if (!m || m.team_size < 2) return;
    const curIds = new Set(
      m.participants.filter((pt) => pt.state === "locked").map((pt) => pt.player_id),
    );
    const prev = prevPartsRef.current;
    prevPartsRef.current = { matchId: m.id, ids: curIds };
    if (!prev || prev.matchId !== m.id) return;
    const nameOf = (id: number) =>
      [...m.team_a_roster, ...m.team_b_roster].find((r) => r.player.id === id)?.player.name ??
      (id === m.player_a.id ? m.player_a.name : id === m.player_b.id ? m.player_b.name : `#${id}`);
    const fresh = m.participants.filter(
      (pt) => pt.state === "locked" && !prev.ids.has(pt.player_id),
    );
    if (fresh.length === 0) return;
    setJoinEvents((ev) => [
      ...fresh.map((pt) => ({
        key: ++joinKeyRef.current,
        text: L(lang, `${nameOf(pt.player_id)} က Team ${pt.side} မှာ ဝင်သွားပြီ`, `${nameOf(pt.player_id)} joined Team ${pt.side}`),
      })),
      ...ev,
    ].slice(0, 3));
  }, [m, lang]);

  const chatMut = useMutation({
    mutationFn: () => api.sendChat({ match_id: matchId, player_id: me!.id, text: chatText }),
    onSuccess: () => { setChatText(""); qc.invalidateQueries({ queryKey: ["match", matchId] }); },
  });
  const readyMut = useMutation({
    mutationFn: () => api.setReady({ match_id: matchId, player_id: me!.id }),
    onSuccess: async (r) => {
      if (!r.ok) { setMsg(r.error); toastError(r.error); }
      // Refetch NOW, not on the next poll tick: if this Ready was the
      // second one, the server has already flipped the match to live and
      // the room must show the live 6-minute countdown immediately.
      await qc.refetchQueries({ queryKey: ["match", matchId] });
      qc.invalidateQueries();
    },
  });
  const resultMut = useMutation({
    mutationFn: () =>
      api.submitResult({
        match_id: matchId, player_id: me!.id, result: myResult === "lose" ? "lose" : "win",
        evidence_base64: evidence?.b64 ?? "", evidence_mime: evidence?.mime ?? "image/png",
      }),
    onSuccess: (r) => {
      setMsg(r.ok
        ? r.outcome === "confirmed" ? L(lang, "ရလဒ် အတည်ပြုပြီးပါပြီ 🏆", "Result confirmed 🏆")
          : r.outcome === "disputed" ? L(lang, "ရလဒ် မတူပါ — Dispute ပွင့်ပါပြီ", "Results differ — dispute opened")
          : L(lang, "တင်ပြီးပါပြီ — opponent ကို စောင့်ပါ", "Submitted — waiting for opponent")
        : r.error);
      if (!r.ok) toastError(r.error);
      qc.invalidateQueries({ queryKey: ["match", matchId] });
    },
  });
  // Feature batch (item 3) + Batch 40: file a dispute with a required
  // reason + 1–10 screenshots. From the result step it opens the
  // dispute (server flips live/result_pending → disputed); on an
  // already-disputed match (opened by mismatched results) it attaches
  // this side's filing. The existing admin resolveDispute decides it.
  // One filing per player.
  const disputeMut = useMutation({
    mutationFn: () =>
      api.submitDispute({
        match_id: matchId, player_id: me!.id,
        reason: disputeReason,
        images: disputeShots.map((s) => ({ base64: s.b64, mime: s.mime })),
      }),
    onSuccess: (r) => {
      setMsg(r.ok
        ? L(lang, "Dispute တင်ပြီးပါပြီ — Admin က သက်သေတွေ စစ်ပြီး ဆုံးဖြတ်ပါမယ်", "Dispute filed — an admin will review the evidence and decide")
        : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) { setDisputeShots([]); setDisputeReason(""); setShowResultDispute(false); }
      qc.invalidateQueries({ queryKey: ["match", matchId] });
    },
  });
  const cancelMut = useMutation({
    mutationFn: () => api.cancelMatch({ match_id: matchId, player_id: me!.id }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Match cancel လုပ်ပြီး coin ပြန်အမ်းပြီးပါပြီ", "Match cancelled and refunded") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const reportMut = useMutation({
    mutationFn: (targetName: string) =>
      api.createReport({ reporter_id: me?.id ?? null, reporter_name: me?.name ?? "", target_name: targetName, reason: reportReason, detail: reportDetail, match_id: matchId, screenshot_base64: reportShot?.b64 ?? "", screenshot_mime: reportShot?.mime ?? "image/png" }),
    onSuccess: (r) => {
      if (r.ok) {
        setReportShot(null);
        setCaseCode(r.case_code);
        // Batch 28: surface the auto-hold outcome right under the
        // case-code confirmation.
        if (r.hold_state !== "") {
          setHoldNote(
            r.hold_amount > 0
              ? L(lang, `အနိုင်ရသူထံမှ 🪙 ${r.hold_amount.toLocaleString()} coin ကို ခေတ္တ ထိန်းထားပြီးပါပြီ`, `${r.hold_amount.toLocaleString()} coins of the winner are now held`)
              : r.hold_received > 0
                ? L(lang, "ထိန်းထားရန် ကျန်ငွေ မရှိပါ", "No available balance could be held")
                : L(lang, "Report တင်ထားသူ သည် ဒီ match မှ coin မရရှိခဲ့ပါ", "The reported player received no coins from this match"),
          );
        }
      } else if (r.error) toastError(r.error);
    },
  });
  // Kick: the server enforces creator + ready_check + participant and
  // refunds/reopens atomically; the client only offers the control to
  // the creator on the other participant's card during ready_check.
  const kickMut = useMutation({
    mutationFn: (pid: number) => api.kickParticipant({ match_id: matchId, player_id: pid }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "ကန်ထုတ်ပြီးပါပြီ — coin အပြည့် ပြန်အမ်းပြီး lobby ပြန်ပွင့်ပါပြီ", "Kicked — coins refunded in full and the lobby is open again") : r.error);
      if (!r.ok) toastError(r.error);
      qc.invalidateQueries();
    },
  });
  // Invite friends: same friends list query as the Profile section
  // (shared cache key), loaded only while the invite panel is open.
  const friendsQ = useQuery({
    queryKey: ["friends", me?.id],
    queryFn: () => api.friendsAction({ action: "list", player_id: me!.id, friend_id: 0 }),
    enabled: !!me && showInvite,
  });
  const inviteMut = useMutation({
    mutationFn: (fid: number) => api.inviteToMatch({ match_id: matchId, challenge_id: 0, player_id: me!.id, friend_id: fid }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "ဖိတ်ပြီးပါပြီ ✓ — friend ဆီ noti ရောက်ပါမယ်", "Invited ✓ — your friend got a notification") : r.error);
      if (!r.ok) toastError(r.error);
    },
  });
  // Team swap (Batch 11): move my locked slot to an empty opposing slot.
  // The server flips the participant row's side and clears my ready.
  const swapMut = useMutation({
    mutationFn: () => api.swapTeamSlot({ match_id: matchId, player_id: me!.id }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "ဘက် ပြောင်းပြီးပါပြီ ⇄ — Ready ပြန်နှိပ်ပေးပါ", "Switched sides ⇄ — please press Ready again") : r.error);
      if (!r.ok) toastError(r.error);
      qc.invalidateQueries({ queryKey: ["match", matchId] });
    },
  });
  // Join slot (Batch 11 + Batch 45 corrected): OPEN join — any
  // signed-in non-participant viewer fills an empty slot on the side
  // THEY pick (per-side buttons). No team membership is needed. The
  // server re-checks every rule and locks the stake; the client only
  // offers the buttons where getMatch says the side is joinable.
  const joinMut = useMutation({
    mutationFn: (side: "A" | "B") => api.joinMatchSlot({ match_id: matchId, player_id: me!.id, side }),
    onSuccess: (r) => {
      if (!r.ok) { setMsg(r.error); toastError(r.error); }
      qc.invalidateQueries({ queryKey: ["match", matchId] });
    },
  });
  // Leave lobby (Batch 45, 20:20): a participant of a still-filling
  // lobby leaves with the stake lock refunded in full; a leader leaving
  // voids the match and reopens the challenge (server-side, same as
  // the leader-kick void). On success the room is left behind — back
  // out to the board, where the freed slot shows as open again.
  const leaveMut = useMutation({
    mutationFn: () => api.leaveMatchSlot({ match_id: matchId, player_id: me!.id }),
    onSuccess: (r) => {
      if (!r.ok) { setMsg(r.error); toastError(r.error); return; }
      qc.invalidateQueries({ queryKey: ["match", matchId] });
      qc.invalidateQueries({ queryKey: ["challenges"] });
      back();
    },
  });
  // Batch 44: while this room is mounted an auto-update reload must
  // NEVER fire. The shell already vetoes it via openMatchId; these
  // named blockers make the room's own danger states explicit: the
  // room itself, a live voice call (voiceOn, or an RTCPeerConnection
  // in any non-idle phase per connState), a half-filled result /
  // dispute / report form (evidence picked, dispute reason or shots,
  // report detail or screenshot), an open kick confirm or invite
  // panel, and any in-flight room mutation.
  useUpdateBlocker("match-room", true);
  useUpdateBlocker("voice-call", voiceOn || connState !== "idle");
  useUpdateBlocker("room-form",
    showResultDispute || disputeShots.length > 0 || disputeReason.trim() !== "" ||
    evidence !== null || reportDetail.trim() !== "" || reportShot !== null ||
    kickTarget !== null || showInvite);
  useUpdateBlocker("room-submitting",
    chatMut.isPending || readyMut.isPending || resultMut.isPending || disputeMut.isPending ||
    cancelMut.isPending || reportMut.isPending || kickMut.isPending || inviteMut.isPending ||
    swapMut.isPending || joinMut.isPending || leaveMut.isPending);
  // Every hook in this component must run on EVERY render, in the same
  // order — so the loading / not-found states are NOT returned here. They
  // render at the bottom, after all hooks. (Returning early above the
  // voice useEffects below made React throw "rendered more hooks than
  // during the previous render" the moment match data arrived, which
  // unmounted the whole app — tapping the floating button or a
  // notification appeared to "not connect" and the screen died.)
  const opponent: Player | null = m ? (isA ? m.player_b : m.player_a) : null;
  const opponentId = opponent?.id ?? 0;
  const readyLeft = m ? new Date(m.ready_deadline).getTime() - now : 0;

  /* ----- WebRTC voice (signaling via server poll) ----- */
  politeRef.current = me && opponent ? me.id > opponent.id : false;
  // ICE servers come from the server (getMatch): public STUN always, plus
  // the admin-configured TURN relay for participants when one is set.
  if (q.data?.ice_servers && q.data.ice_servers.length > 0) iceRef.current = q.data.ice_servers;
  const stopVoice = (notifyPeer: boolean) => {
    voiceOnRef.current = false;
    setVoiceOn(false);
    setSpeaking(false);
    setRemoteSpeaking(false);
    setConnState("idle");
    if (notifyPeer && me && isParticipant) {
      api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "bye", payload: "" }).catch(() => {});
    }
    try { pcRef.current?.close(); } catch { /* closed */ }
    pcRef.current = null;
    pendingIceRef.current = [];
    iceRestartRef.current = 0;
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
    localStreamRef.current = null;
  };
  const watchSpeaking = (stream: MediaStream, setFlag: (b: boolean) => void) => {
    try {
      const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      const src = ac.createMediaStreamSource(stream);
      const an = ac.createAnalyser();
      an.fftSize = 256;
      src.connect(an);
      const data = new Uint8Array(an.frequencyBinCount);
      const tick = () => {
        if (!voiceOnRef.current) { ac.close().catch(() => {}); return; }
        an.getByteFrequencyData(data);
        const avg = data.reduce((a, b) => a + b, 0) / Math.max(1, data.length);
        setFlag(avg > 18);
        setTimeout(tick, 180);
      };
      tick();
    } catch { /* analyser unavailable */ }
  };
  const ensurePc = (): RTCPeerConnection | null => {
    if (!me) return null;
    if (pcRef.current) return pcRef.current;
    let pc: RTCPeerConnection;
    try {
      // ICE servers from the server (STUN set + TURN relay when the admin
      // configured one). The built-in STUN set is the fallback for the
      // first moments before getMatch returns.
      const fromServer = iceRef.current;
      const iceServers: RTCIceServer[] = fromServer.length > 0
        ? fromServer.map((s) => ({
            urls: s.urls,
            ...(s.username ? { username: s.username } : {}),
            ...(s.credential ? { credential: s.credential } : {}),
          }))
        : [
            { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302", "stun:stun2.l.google.com:19302", "stun:stun3.l.google.com:19302", "stun:stun4.l.google.com:19302"] },
            { urls: "stun:stun.cloudflare.com:3478" },
          ];
      pc = new RTCPeerConnection({ iceServers });
    } catch {
      setVoiceStatus(L(lang, "ဒီ browser မှာ WebRTC မရပါ", "WebRTC is not available in this browser"));
      return null;
    }
    pcRef.current = pc;
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => pc.addTrack(t, localStreamRef.current!));
    }
    pc.ontrack = (ev) => {
      const stream = ev.streams[0];
      if (stream && remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = stream;
        remoteAudioRef.current.play().catch(() => {});
        watchSpeaking(stream, setRemoteSpeaking);
      }
    };
    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "ice", payload: JSON.stringify(ev.candidate.toJSON()) }).catch(() => {});
      }
    };
    pc.onconnectionstatechange = () => {
      setConnState(pc.connectionState);
      if (pc.connectionState === "connected") {
        iceRestartRef.current = 0;
        setVoiceStatus(L(lang, "ချိတ်ဆက်ပြီးပါပြီ — စကားပြောနိုင်ပါတယ်", "Connected — you can talk now"));
      }
      if (pc.connectionState === "failed") setVoiceStatus(L(lang, "ချိတ်ဆက်မှု ပြတ်သွားပါတယ် — အလိုအလျောက် ပြန်ချိတ်နေပါတယ်… မရရင် Reconnect နှိပ်ပါ", "Connection failed — reconnecting automatically… if it doesn't recover, tap Reconnect"));
      if (pc.connectionState === "disconnected") setVoiceStatus(L(lang, "ချိတ်ဆက်မှု အားနည်းနေပါတယ် — ပြန်ချိတ်နေပါတယ်…", "Connection is weak — reconnecting…"));
    };
    pc.oniceconnectionstatechange = () => {
      // ICE-level failure is the usual mobile-data failure mode: restart
      // ICE (fresh candidates via STUN) instead of dying silently.
      // restartIce() fires onnegotiationneeded, which re-offers.
      if (pc.iceConnectionState === "failed" && voiceOnRef.current) {
        if (iceRestartRef.current < 4) {
          iceRestartRef.current += 1;
          setVoiceStatus(L(lang, "ကွန်ရက် ပြောင်းသွားပါတယ် — ပြန် ချိတ်နေပါတယ်…", "Network path lost — reconnecting…"));
          try { pc.restartIce(); } catch { /* pc closing */ }
        } else {
          const hasTurn = iceRef.current.some((sv) => sv.urls.some((u) => u.startsWith("turn")));
          setVoiceStatus(hasTurn
            ? L(lang, "ချိတ်ဆက်လို့ မရပါ — Reconnect နှိပ်ပြီး ပြန်ကြိုးစားပါ (နှစ်ယောက်လုံး Voice ဝင်ထားရပါမယ်)", "Could not connect — tap Reconnect to try again (both players must be in Voice)")
            : L(lang, "ချိတ်ဆက်လို့ မရပါ — ဒီ network မှာ TURN relay လိုပါတယ် (Admin က TURN မထည့်ရသေးရင် တချို့ mobile data မှာ voice မချိတ်နိုင်ပါ)", "Could not connect — this network needs a TURN relay (until the admin configures one, voice may not connect on some mobile data)"));
        }
      }
      if (pc.iceConnectionState === "disconnected" && voiceOnRef.current) {
        setVoiceStatus(L(lang, "ချိတ်ဆက်မှု အားနည်းနေပါတယ် — စောင့်ပါ၊ ပြန်ချိတ်ပါမယ်…", "Connection is weak — hold on, reconnecting…"));
      }
    };
    pc.onnegotiationneeded = async () => {
      if (!voiceOnRef.current || makingOfferRef.current) return;
      try {
        makingOfferRef.current = true;
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "offer", payload: JSON.stringify(pc.localDescription) });
      } catch { /* retry on next poll */ } finally { makingOfferRef.current = false; }
    };
    return pc;
  };
  const startVoice = async (reconnect = false) => {
    if (!me || !isParticipant) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setVoiceStatus(L(lang, "ဒီ browser မှာ mic မရပါ (HTTPS လိုပါတယ်)", "Microphone is not available in this browser"));
      return;
    }
    try {
      if (reconnect) stopVoice(false);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      localStreamRef.current = stream;
      stream.getAudioTracks().forEach((t) => { t.enabled = !muted; });
      voiceOnRef.current = true;
      setVoiceOn(true);
      setVoiceStatus(L(lang, "Opponent ကို စောင့်နေပါတယ်… opponent Voice ဝင်ရင် အလိုအလျောက် ချိတ်ပါမယ်", "Waiting for opponent… connects automatically when they join voice"));
      watchSpeaking(stream, setSpeaking);
      const pc = ensurePc();
      // If the pc was created earlier by the signaling poll (before the mic
      // stream existed), it has no senders — attach the tracks now, or the
      // peer connects but hears nothing.
      if (pc && localStreamRef.current) {
        const sent = new Set(pc.getSenders().map((s) => s.track).filter(Boolean));
        localStreamRef.current.getTracks().forEach((t) => { if (!sent.has(t)) pc.addTrack(t, localStreamRef.current!); });
      }
      if (pc && pc.signalingState === "stable" && !pc.localDescription) {
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "offer", payload: JSON.stringify(pc.localDescription) });
      }
      await api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "join", payload: "" });
    } catch (e) {
      // Item 11: never fail silently — name the actual mic problem so the
      // player knows what to fix (denied vs no mic vs mic busy are very
      // different fixes, and one catch-all message hid all of them).
      const name = (e as { name?: string } | null)?.name ?? "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        setVoiceStatus(L(lang, "Mic permission မရပါ — browser setting မှာ mic ခွင့်ပြုပါ", "Mic permission denied — allow the microphone in browser settings"));
      } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setVoiceStatus(L(lang, "ဒီ device မှာ mic မတွေ့ပါ — mic ပါတဲ့ device (သို့) headset နဲ့ ပြန်ကြိုးစားပါ", "No microphone found on this device — try a device or headset with a mic"));
      } else if (name === "NotReadableError" || name === "TrackStartError") {
        setVoiceStatus(L(lang, "Mic ကို အခြား app တစ်ခုက သုံးနေပါတယ် — အဲ့ဒီ app ကို ပိတ်ပြီး ပြန်ကြိုးစားပါ", "The mic is busy in another app — close that app and try again"));
      } else {
        setVoiceStatus(L(lang, "Mic ဖွင့်လို့ မရပါ — ပြန်ကြိုးစားပါ", "Could not open the microphone — please try again"));
      }
    }
  };
  // Poll signaling while voice is on
  useEffect(() => {
    if (!voiceOn || !me) return;
    let alive = true;
    const poll = async () => {
      if (!alive || !voiceOnRef.current) return;
      try {
        const r = await api.voiceSignalPoll({ match_id: matchId, player_id: me.id, since_id: lastSignalRef.current });
        for (const sig of r.signals) {
          lastSignalRef.current = Math.max(lastSignalRef.current, sig.id);
          if (sig.kind === "bye") { setVoiceStatus(L(lang, "Opponent voice က ထွက်သွားပါတယ်", "Opponent left voice")); continue; }
          if (sig.kind === "join") {
            // Peer (re)joined — if we have no live connection, send a fresh
            // offer; if the old connection died, restart ICE first so the
            // new offer carries fresh candidates.
            const pc = ensurePc();
            if (pc && pc.connectionState !== "connected" && pc.connectionState !== "connecting") {
              if (pc.connectionState === "failed" || pc.connectionState === "disconnected" || pc.iceConnectionState === "failed") {
                try { pc.restartIce(); } catch { /* pc closing */ }
              }
              if (politeRef.current === false && pc.signalingState === "stable") {
                try {
                  const offer = await pc.createOffer();
                  await pc.setLocalDescription(offer);
                  await api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "offer", payload: JSON.stringify(pc.localDescription) });
                } catch { /* ignore */ }
              }
            }
            continue;
          }
          const pc = ensurePc();
          if (!pc) continue;
          try {
            // ICE candidates that arrive before the remote description is
            // set MUST be queued, not dropped — addIceCandidate throws
            // without a remote description, and silently losing early
            // candidates is a classic "never connects on mobile data" bug.
            const flushIce = async () => {
              const queued = pendingIceRef.current.splice(0);
              for (const c of queued) {
                try { await pc.addIceCandidate(c); } catch { /* stale candidate */ }
              }
            };
            if (sig.kind === "offer") {
              const desc = JSON.parse(sig.payload) as RTCSessionDescriptionInit;
              const collision = makingOfferRef.current || pc.signalingState !== "stable";
              if (collision && !politeRef.current) continue;
              if (collision) await pc.setLocalDescription({ type: "rollback" });
              await pc.setRemoteDescription(desc);
              await flushIce();
              const answer = await pc.createAnswer();
              await pc.setLocalDescription(answer);
              await api.voiceSignalSend({ match_id: matchId, from_player_id: me.id, to_player_id: opponentId, kind: "answer", payload: JSON.stringify(pc.localDescription) });
            } else if (sig.kind === "answer") {
              const desc = JSON.parse(sig.payload) as RTCSessionDescriptionInit;
              if (pc.signalingState === "have-local-offer") {
                await pc.setRemoteDescription(desc);
                await flushIce();
              }
            } else if (sig.kind === "ice") {
              const cand = JSON.parse(sig.payload) as RTCIceCandidateInit;
              if (pc.remoteDescription) {
                await pc.addIceCandidate(cand);
              } else {
                pendingIceRef.current.push(cand);
              }
            }
          } catch { /* stale signal — ignore */ }
        }
      } catch { /* poll retry */ }
    };
    const t = setInterval(poll, 1200);
    poll();
    return () => { alive = false; clearInterval(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceOn, matchId, me?.id]);
  // Cleanup on unmount
  useEffect(() => () => {
    voiceOnRef.current = false;
    try { pcRef.current?.close(); } catch { /* closed */ }
    localStreamRef.current?.getTracks().forEach((t) => t.stop());
  }, []);
  // If a poll ever lands on the in-between frame (both Ready recorded,
  // status not yet "live"), pull the live payload right away instead of
  // sitting on the ready panel until the next poll tick.
  useEffect(() => {
    if (m?.status === "ready_check" && m.a_ready && m.b_ready) void q.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m?.status, m?.a_ready, m?.b_ready, matchId]);
  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    localStreamRef.current?.getAudioTracks().forEach((t) => { t.enabled = !next; });
  };

  const onFriendChanged = () => {
    qc.invalidateQueries({ queryKey: ["match", matchId] });
    qc.invalidateQueries({ queryKey: ["friends", me?.id] });
    qc.invalidateQueries({ queryKey: ["challenges"] });
  };
  const PlayerCard = ({ p, ready, isMe, kickable = false, friendState, onFriendChanged }: {
    p: Player; ready: boolean; isMe: boolean; kickable?: boolean;
    friendState?: "friend" | "added_you" | "none";
    onFriendChanged?: () => void;
  }) => (
    <div className="flex-1 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5 text-center">
      <div className="flex justify-center"><PlayerAvatar id={p.id} name={p.name} color={p.avatar_color} size={52} imageUrl={p.avatar_url} meId={me?.id} /></div>
      <p className="mt-1 flex items-center justify-center gap-1.5 font-bold">
        <PlayerName id={p.id} name={p.name} meId={me?.id} className="truncate" />
        <PresenceDot online={p.is_online} />
        {isMe && <span className="text-[#f3d27a]">(သင်)</span>}
      </p>
      {p.game_name && <p className="truncate text-[11px] font-semibold text-[#f3d27a]">🎮 {p.game_name}</p>}
      <p className="text-[11px] text-amber-300">{p.rank} • {p.win_rate}% WR • Rep {p.reputation}</p>
      <div className="mt-2 grid gap-1 text-left text-[11px]">
        <span className="flex items-center justify-between gap-1">MLBB ID <CopyBtn value={p.mlbb_id} label="MLBB ID" /></span>
        <span className="flex items-center justify-between gap-1">Server ID <CopyBtn value={p.server_id} label="Server ID" /></span>
      </div>
      <p className={`mt-2 font-bold ${ready ? "text-emerald-300" : "text-[var(--dim)]"}`}>
        {ready ? "✅ Ready" : L(lang, "Ready မဖြစ်သေး", "Not ready")}
      </p>
      {/* Batch 13: Add-Friend control under the Ready line — only when
          the parent supplied a friendship state and never on the
          viewer's own card. */}
      {friendState !== undefined && onFriendChanged && !isMe && me && (
        <div className="mt-2">
          <FriendButton lang={lang} meId={me.id} targetId={p.id} state={friendState} onChanged={onFriendChanged} />
        </div>
      )}
      {/* Creator kick — rendered ONLY on the other participant's card,
          ONLY for the creator, ONLY during ready_check (the server
          enforces all three again). Two-step inline confirm so a
          misclick can never kick: first tap arms, second confirms. */}
      {kickable && m?.status === "ready_check" && (
        kickTarget === p.id ? (
          <div className="mt-2 flex gap-1">
            <button type="button" className={`${btnDanger} flex-1 py-1.5 text-[12px]`} disabled={kickMut.isPending}
              onClick={() => { setKickTarget(null); kickMut.mutate(p.id); }}>
              {L(lang, "သေချာတယ် — ကန်ထုတ်", "Yes, kick")}
            </button>
            <button type="button" className={`${btnGhost} flex-1 py-1.5 text-[12px]`} onClick={() => setKickTarget(null)}>
              {L(lang, "မလုပ်တော့", "Keep")}
            </button>
          </div>
        ) : (
          <button type="button" className={`${btnDanger} mt-2 w-full py-1.5 text-[12px]`} onClick={() => setKickTarget(p.id)}>
            🦵 {L(lang, "ကန်ထုတ်", "Kick")}
          </button>
        )
      )}
    </div>
  );

  // Loading / not-found states — deliberately AFTER every hook above, so
  // the hook order never changes between the loading render and the
  // loaded render (see the note at the top of this component).
  if (q.isPending) return <div className="p-4 text-[var(--dim)]">Loading match room…</div>;
  if (!m || !opponent) return (
    <div className="p-4">
      <button type="button" className={btnGhost} onClick={back}>‹ {L(lang, "ပြန်သွားရန်", "Back")}</button>
      <p className="mt-3 text-[var(--dim)]">{L(lang, "Match မတွေ့ပါ", "Match not found")}</p>
    </div>
  );

  // Batch 11: the viewer's own snapshot side — read from their
  // participant row (post-swap aware), falling back to the leader
  // columns for pre-snapshot matches. Drives the ⇄ swap affordance on
  // opposing empty slots; the server enforces every rule again.
  const myPartRow = m.participants.find((pt) => pt.player_id === me?.id) ?? null;
  const mySide: "A" | "B" | null = myPartRow
    ? myPartRow.side === "B" ? "B" : "A"
    : isA ? "A" : isB ? "B" : null;
  const canSwap = !!myPartRow && myPartRow.state === "locked" && m.status === "ready_check";
  // Batch 45 (corrected): ALL sides this viewer may still join (from
  // getMatch) — drives the per-side "Join slot" buttons on each side's
  // empty slots. Falls back to the legacy single-side field.
  const viewerJoinSides: ("A" | "B")[] = q.data?.viewer_join_sides ?? (q.data?.viewer_join_side ? [q.data.viewer_join_side] : []);
  // Batch 45 (corrected): a non-leader participant (open slot joiner)
  // is IN this match too — they ready up in the room (their participant
  // row) and can chat, exactly like the server already allows.
  const amInMatch = isParticipant || !!myPartRow;
  const myReadyFlag = isA ? m.a_ready : isB ? m.b_ready : (myPartRow?.ready ?? false);
  // Feature batch (item 3): the viewer's own already-stored result
  // screenshot (their side's evidence column) — a result submit may
  // rely on it instead of picking a new file.
  const myStoredEvidence = isA ? m.a_evidence_url : isB ? m.b_evidence_url : "";
  const iFiledDispute = (q.data?.disputes ?? []).some((d) => me && d.filer_id === me.id);
  // The dispute form (required reason + 1–10 screenshots) — Batch 40:
  // shared by the result-step inline dispute form (opens the dispute)
  // and the second-side filing on an already-disputed match (opened
  // by mismatched results). Both filings carry the same evidence
  // standard: reason + screenshots, no accidental-tap dispute.
  const disputeForm = (
    <>
      <label className="mt-2 block">
        <span className="text-[var(--dim)]">{L(lang, "Dispute အကြောင်းပြချက် (မဖြစ်မနေ)", "Dispute reason (required)")}</span>
        <textarea aria-label="Dispute reason" {...FIELDS.submitDispute.reason} className={inputCls} rows={2} value={disputeReason} onChange={(e) => setDisputeReason(e.target.value)}
          placeholder={L(lang, "ဘာကြောင့် အငြင်းပွားတာလဲ ရေးပါ…", "Why are you disputing this match…")} />
      </label>
      <label className="mt-2 block">
        <span className="text-[var(--dim)]">{L(lang, "Dispute သက်သေ Screenshot (၁ ပုံ မှ ၁၀ ပုံ အထိ)", "Dispute screenshots (1–10)")}</span>
        <input aria-label="Dispute screenshots" type="file" accept="image/*" multiple className={inputCls}
          onChange={async (e) => {
            const files = Array.from(e.target.files ?? []);
            const picked: { b64: string; mime: string }[] = [];
            for (const f of files) {
              const verr = validateImageFile(f, lang);
              if (verr) { toastError(verr); continue; }
              picked.push(await fileToB64(f));
            }
            setDisputeShots((prev) => {
              if (prev.length + picked.length > 10)
                toastError(L(lang, "အများဆုံး ၁၀ ပုံပဲ တင်နိုင်ပါတယ်", "Maximum 10 screenshots"));
              return [...prev, ...picked].slice(0, 10);
            });
            e.target.value = "";
          }} />
      </label>
      {disputeShots.length > 0 && (
        <div className="mt-2">
          <p className="text-emerald-300">📎 {disputeShots.length}/10 {L(lang, "ပုံ ရွေးထားပါတယ်", "screenshots selected")}</p>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {disputeShots.map((s, i) => (
              <span key={i} className="relative inline-block">
                <img src={`data:${s.mime};base64,${s.b64}`} alt="" className="h-14 w-14 rounded-lg object-cover" />
                <button type="button" aria-label="Remove screenshot" className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-500 text-[11px] font-bold text-white"
                  onClick={() => setDisputeShots((prev) => prev.filter((_, j) => j !== i))}>×</button>
              </span>
            ))}
          </div>
        </div>
      )}
      <button type="button" className={`${btnPrimary} mt-2 w-full`} disabled={disputeShots.length < 1 || disputeReason.trim() === "" || disputeMut.isPending || (m.status !== "disputed" && !unlocked)}
        onClick={() => disputeMut.mutate()}>
        ⚖️ {m.status !== "disputed" && !unlocked ? `🔒 ${fmtElapsed(unlockMs - now)}` : L(lang, "Dispute တင်မည်", "File dispute")}
      </button>
    </>
  );

  return (
    <div className="relative mx-auto w-full max-w-3xl px-3 pb-24 pt-[env(safe-area-inset-top)]">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={settings ? pageArtSrc(settings, "challenge_bg", wallVsArt) : wallVsArt} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      <div className="flex items-center gap-2 py-3">
        <button type="button" className={btnGhost} onClick={back} aria-label="Back">
          <Icon d={I.back} className="h-4 w-4" />
        </button>
        <RoleArtImg heroRule={m.hero_rule} size={40} />
        <div className="flex-1">
          <p className="text-[17px] font-extrabold">{matchDescriptor(lang, m)}</p>
          <p className="text-[11px] text-[var(--dim)]">
            {L(lang, "Match Room", "Match Room")} • {m.code} • 🪙 {L(lang, "ဝင်ကြေး", "Entry")} {m.stake}{m.team_size > 1 ? ` × ${2 * m.team_size} = 🎯 Pot ${m.pot}` : ""} • Fee {m.fee_amount} • 🏆 {m.team_size > 1 ? `${L(lang, "တစ်ယောက်", "each")} ` : ""}{m.payout_preview}
          </p>
        </div>
        <StatusChip status={m.status} />
      </div>

      {heroRuleLabel(lang, m.hero_rule) && (
        <div className="mb-2 rounded-xl border border-[#caa12f66] bg-[#e9c767]/10 p-3 text-center">
          <p className="text-[11px] font-semibold text-[var(--dim)]">{L(lang, "Hero Role", "Hero Role")}</p>
          <div className="mt-1 flex items-center justify-center gap-2">
            <RoleArtImg heroRule={m.hero_rule} size={44} />
            <p className="text-[17px] font-extrabold">{heroRuleLabel(lang, m.hero_rule)}</p>
          </div>
          {m.hero_rule === "discuss" && (
            <p className="mt-1 text-[12px] font-semibold text-amber-100">{L(lang, "Hero ကို Chatbox မှာ ဆွေးနွေးရွေးပါ", "Hero ကို Chatbox မှာ ဆွေးနွေးရွေးပါ")}</p>
          )}
          {m.hero_rule === "any" && (
            <p className="mt-1 text-[12px] text-amber-100">{L(lang, "Any Hero — Hero ကန့်သတ်ချက် မရှိပါ", "Any Hero — no hero restriction")}</p>
          )}
        </div>
      )}

      {m.custom_rules && <p className="mb-2 rounded-lg bg-[var(--surface-alt)] p-2">📜 {m.custom_rules}</p>}
      {msg && <p className="mb-2 rounded-lg border border-[#caa12f66] bg-[#e9c767]/10 p-2">{msg}</p>}

      {/* Batch 45: live join events while the lobby is still filling —
          fed by the diff effect above on the normal 2s getMatch poll. */}
      {m.team_size > 1 && m.status === "ready_check" && joinEvents.length > 0 && (
        <div className="mb-2 grid gap-1">
          {joinEvents.map((ev) => (
            <p key={ev.key} className="fade-enter rounded-lg border border-emerald-400/30 bg-emerald-400/10 p-2 text-[12px] font-semibold text-emerald-200">
              👥 {ev.text}
            </p>
          ))}
        </div>
      )}

      {m.team_size > 1 ? (
        /* Team match: per-team slot columns, mirroring the lobby panel.
           Every filled slot is the SAME full profile card as the 1v1 room,
           fed by the server's per-slot roster payload (team_a_roster /
           team_b_roster: real member profiles + their Team-section ready
           flags, captain first). Slots beyond the roster stay as waiting
           placeholder frames. All of it re-renders on the room's normal
           getMatch poll — no reload needed. */
        <div className="grid grid-cols-2 gap-2">
          {[0, 1].map((side) => {
            const captain = side === 0 ? m.player_a : m.player_b;
            const capReady = side === 0 ? m.a_ready : m.b_ready;
            const capIsMe = side === 0 ? isA : isB;
            const roster = side === 0 ? m.team_a_roster : m.team_b_roster;
            const teamReady = side === 0 ? m.team_a_ready : m.team_b_ready;
            // The captain always occupies slot 1; when their team roster
            // exists it supplies the remaining filled slots (and the
            // captain's own entry, whose ready badge follows the room's
            // Ready state rather than the Team-section flag).
            const slots: { p: Player; ready: boolean; isMe: boolean }[] =
              roster.length > 0
                ? roster.map((e) => ({
                    p: e.player,
                    ready: e.player.id === captain.id ? capReady : e.ready,
                    isMe: !!me && e.player.id === me.id,
                  }))
                : [{ p: captain, ready: capReady, isMe: capIsMe }];
            if (slots[0] && slots[0].p.id !== captain.id)
              slots.unshift({ p: captain, ready: capReady, isMe: capIsMe });
            const filled = slots.slice(0, m.team_size);
            return (
              <div key={side} className="grid content-start gap-2">
                <p className="text-center text-[11px] font-bold text-[var(--dim)]">
                  {side === 0 ? "Team A" : "Team B"} • {filled.length}/{m.team_size}
                  {teamReady && <span className="text-emerald-300"> • ✅ {L(lang, "Team Ready", "Team ready")}</span>}
                </p>
                {filled.map((s) => (
                  <PlayerCard key={s.p.id} p={s.p} ready={s.ready} isMe={s.isMe}
                    friendState={q.data?.friend_states?.[String(s.p.id)]}
                    onFriendChanged={onFriendChanged}
                    kickable={s.p.id !== me?.id && ((isA && s.p.id !== m.player_a.id) || (isB && side === 1 && s.p.id !== m.player_b.id))} />
                ))}
                {Array.from({ length: Math.max(0, m.team_size - filled.length) }, (_, i) => {
                  // Batch 11: an EMPTY slot is actionable during
                  // ready_check — participants get the invite tile
                  // (opens the friends sheet), and a participant whose
                  // own side is the OTHER one also gets the ⇄ swap
                  // button for this slot. Both may coexist here.
                  const slotSide = side === 0 ? "A" : "B";
                  const isOpposing = !!mySide && slotSide !== mySide;
                  return (
                    <div key={`wait-${i}`} className="relative rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] p-2.5 text-center">
                      {canSwap && isOpposing && (
                        <button type="button" aria-label={L(lang, "ဒီဘက် ပြောင်းမယ်", "Move to this side")}
                          className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-[#e9c767] text-[14px] font-black text-[#03222e] disabled:opacity-40"
                          disabled={swapMut.isPending}
                          onClick={() => swapMut.mutate()}>
                          ⇄
                        </button>
                      )}
                      <div className="flex justify-center"><span className="flex h-[52px] w-[52px] items-center justify-center rounded-full bg-[var(--surface-alt)] text-[20px]">👤</span></div>
                      <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "စောင့်နေဆဲ…", "Waiting…")}</p>
                      {viewerJoinSides.includes(slotSide) && m.status === "ready_check" && (
                        <>
                          <button type="button" className={`${btnPrimary} mt-2 w-full py-1.5 text-[12px]`} disabled={joinMut.isPending}
                            aria-label={L(lang, `Team ${slotSide} မှာ ဝင်မယ်`, `Join Team ${slotSide}`)}
                            onClick={() => joinMut.mutate(slotSide)}>
                            ➕ Team {slotSide} {L(lang, "ဝင်မယ်", "Join")}
                          </button>
                          <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, `${m.stake} coins lock ဖြစ်ပါမယ်`, `locks ${m.stake} coins`)}</p>
                        </>
                      )}
                      {isParticipant && m.status === "ready_check" && (
                        <button type="button" className={`${btnGhost} mt-2 w-full py-1.5 text-[12px]`} onClick={() => setShowInvite(true)}>
                          📩 {L(lang, "သူငယ်ချင်းအား ဖိတ်ခေါ်မည်", "Invite a friend")}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex items-stretch gap-2">
          <PlayerCard p={m.player_a} ready={m.a_ready} isMe={isA}
            friendState={q.data?.friend_states?.[String(m.player_a.id)]} onFriendChanged={onFriendChanged} />
          <div className="flex items-center font-black italic text-fuchsia-400">VS</div>
          {/* Batch 11: NO kick control in 1v1 rooms — kick exists only in
              team rooms (2v2–5v5); the server rejects size-1 kicks too. */}
          <PlayerCard p={m.player_b} ready={m.b_ready} isMe={isB}
            friendState={q.data?.friend_states?.[String(m.player_b.id)]} onFriendChanged={onFriendChanged} />
        </div>
      )}

      {/* Batch 45 (20:20/20:22): spectator full notice — a team lobby in
          ready_check with every slot filled accepts no more joins; it
          is listed under current/live matches until it starts. */}
      {!amInMatch && m.team_size >= 2 && m.status === "ready_check" &&
        m.participants.filter((p) => p.state === "locked").length >= 2 * m.team_size && (
          <p className="mt-3 rounded-xl border border-[#fb4d6d]/40 bg-[#fb4d6d]/10 p-2.5 text-center text-[12px] font-bold text-[#fb8fa5]">
            🔴 {L(lang, "လူပြည့်သွားပြီ — နောက်ထပ် ဝင်လို့ မရတော့ပါ", "Lobby full — no more joins")}
          </p>
        )}

      {/* Invite friends (Batch 7 H) — participants only, ready_check
          only. Tapping Invite opens my friends list (with presence
          dots); each friend gets ONE notification carrying this
          match_id — tapping it opens this room. The server enforces
          friends-only + the 5-minute per-(match, friend) throttle. */}
      {isParticipant && m.status === "ready_check" && (
        <div className={`${cardCls} mt-3`}>
          <div className="flex items-center gap-2">
            <p className="flex-1 font-bold">📩 {L(lang, "သူငယ်ချင်းကို ဒီ lobby ထဲ ဖိတ်ရန်", "Invite a friend to this lobby")}</p>
            <button type="button" className={btnPrimary} aria-expanded={showInvite} onClick={() => setShowInvite(true)}>
              {L(lang, "ဖိတ်မယ်", "Invite")}
            </button>
          </div>
        </div>
      )}

      {/* Friends invite SHEET (Batch 11) — a fixed slide-over opened by
          the invite card AND by every empty slot's invite tile. Each
          friend row: avatar, name, shared presence dot, and a "+"
          button calling the existing inviteToMatch (friends-only,
          throttled, one notification with this match_id). Friends
          already in the match show the in-match state instead. */}
      {showInvite && isParticipant && m.status === "ready_check" && (
        <div className="fade-enter fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center"
          role="dialog" aria-label={L(lang, "သူငယ်ချင်းအား ဖိတ်ခေါ်မည်", "Invite a friend")}>
          <div className="pop-enter max-h-[82vh] w-full max-w-md overflow-y-auto rounded-t-2xl border border-[var(--border)] bg-[var(--surface)] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:rounded-2xl">
            <div className="flex items-center gap-2">
              <p className="flex-1 font-bold">📩 {L(lang, "သူငယ်ချင်းအား ဖိတ်ခေါ်မည်", "Invite a friend")}</p>
              <button type="button" className={btnGhost} aria-label={L(lang, "ပိတ်မယ်", "Close")} onClick={() => setShowInvite(false)}>✕</button>
            </div>
            <div className="mt-2 grid gap-1.5">
              {friendsQ.isPending && <p className="text-[var(--dim)]">…</p>}
              {!friendsQ.isPending && (friendsQ.data?.friends ?? []).length === 0 && (
                <p className="text-[var(--dim)]">{L(lang, "သူငယ်ချင်း မရှိသေးပါ — Home မှာ နာမည် / MLBB ID နဲ့ ရှာပြီး Add Friend လုပ်ပါ", "No friends yet — search by name / MLBB ID on Home and Add Friend first")}</p>
              )}
              {(friendsQ.data?.friends ?? []).map((f) => {
                const inMatch = f.id === m.player_a.id || f.id === m.player_b.id
                  || m.participants.some((pt) => pt.player_id === f.id);
                return (
                  <div key={f.id} className="flex items-center gap-2 rounded-xl bg-[var(--surface-alt)] p-2">
                    <Avatar name={f.name} color={f.avatar_color} size={34} imageUrl={f.avatar_url} />
                    <div className="min-w-0 flex-1">
                      <p className="flex items-center gap-1.5 font-bold">
                        <span className="truncate">{f.name}</span>
                        <PresenceDot online={f.is_online} />
                      </p>
                      <p className="text-[11px] text-[var(--dim)]">ID {f.mlbb_id || "—"} ({f.server_id || "—"})</p>
                    </div>
                    {inMatch ? (
                      <span className="shrink-0 rounded-full bg-[#e9c767]/15 px-2 py-1 text-[11px] font-bold text-[#f3d27a]">
                        {L(lang, "ပွဲထဲမှာ ရှိပြီး", "In this match")}
                      </span>
                    ) : (
                      <button type="button" className={`${btnPrimary} shrink-0 px-3 py-1.5 text-[15px] font-black`}
                        aria-label={L(lang, `${f.name} ကို ဖိတ်မယ်`, `Invite ${f.name}`)}
                        disabled={inviteMut.isPending}
                        onClick={() => inviteMut.mutate(f.id)}>
                        +
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Team gate note (team matches only) — hero picking/bans are NOT
          part of the room any more: the hero is fixed at challenge
          creation for Same Hero challenges, and chosen in-game otherwise. */}
      {m.team_gate_required && m.status === "ready_check" && (
        <p className="mt-3 rounded-lg border border-amber-400/30 bg-amber-400/10 p-2 text-[12px] text-amber-200">
          👥 {L(lang, "အဖွဲ့လိုက် ပွဲ: အဖွဲ့သားအားလုံး Ready ဖြစ်မှ ပွဲစနိုင်ပါတယ် (ဒီ Room ထဲမှာပဲ Ready နှိပ်လို့ရပါတယ်)", "Team match: everyone on both teams must be Ready before start (you can press Ready right here in the room)")}
          {" — "}A: {m.team_a_ready ? "✅" : "⏳"} B: {m.team_b_ready ? "✅" : "⏳"}
        </p>
      )}

      {/* Status / timers */}
      <div className={`${cardCls} mt-3 text-center`}>
        {effectiveStatus === "ready_check" && (
          <>
            <p className="text-[var(--dim)]">{L(lang, "Ready နှိပ်ရန် ကျန်ချိန်", "Time left to press Ready")}</p>
            <p className={`text-[26px] font-black ${readyLeft < 30000 ? "text-[#fb7185]" : "text-[#f3d27a]"}`}>{fmtClock(readyLeft)}</p>
            {m.first_ready_at && (
              <p className="mx-auto mt-2 max-w-md rounded-lg border border-rose-400/50 bg-rose-500/15 p-2 text-[13px] font-bold text-rose-200">
                {L(lang, `⏳ Ready countdown: ${fmtElapsed(readyLeft)} — အချိန်ကုန်ရင် Ready မနှိပ်တဲ့ဘက် အရှုံးသတ်မှတ်ပြီး ငွေ ပြန်မအမ်းပါ`, `⏳ Ready countdown: ${fmtElapsed(readyLeft)} — when it ends, the side that hasn't Readied loses by forfeit, no refund`)}
              </p>
            )}
            {readyLeft <= 0 && <p className="text-[#fb7185]">{L(lang, "အချိန်ကုန်ပါပြီ — match ကို cancel လုပ်နိုင်ပါတယ်", "Time is up — the match can be cancelled")}</p>}
            {amInMatch && !myReadyFlag && (
              <>
                <p className="mx-auto mt-2 max-w-md rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-[12px] font-semibold text-amber-200">
                  ⚠️ {L(lang, "Ready နှိပ်ပြီးရင် ဒီပွဲကို ဖျက်လို့ မရတော့ပါ — ဆော့ကို ဆော့ရပါမယ်။ သေချာမှ Ready နှိပ်ပါ။", "Once you press Ready this match cannot be cancelled — you must play it. Press Ready only when you are sure.")}
                </p>
                <button type="button" className={`${btnPrimary} glow-cyan mt-2 w-full py-3 text-[15px]`} disabled={readyMut.isPending} onClick={() => readyMut.mutate()}>
                  ✅ READY
                </button>
              </>
            )}
            {amInMatch && myReadyFlag && (
              <p className="text-emerald-300">{L(lang, "သင် Ready ဖြစ်ပါပြီ — opponent ကို စောင့်ပါ (Ready နှိပ်ပြီးသား ပွဲကို ဖျက်လို့ မရတော့ပါ)", "You are ready — waiting for opponent (a readied match can no longer be cancelled)")}</p>
            )}
            {/* Batch 45 (20:20): LEAVE a still-filling lobby — stake lock
                refunded in full, slot reopens on the board. A leader
                leaving voids the match and reopens the challenge, so
                the confirm copy says so for leaders. */}
            {amInMatch && (
              confirmLeave ? (
                <div className="mx-auto mt-3 max-w-md rounded-xl border border-[#fb4d6d]/50 bg-[#fb4d6d]/10 p-3">
                  <p className="text-[12px] font-semibold text-rose-200">
                    {isParticipant
                      ? L(lang, "Leader ထွက်ရင် ဒီ match ပျက်ပြီး lock ထားတဲ့ coin အားလုံး အားလုံးကို ပြန်အမ်းမယ်၊ lobby ပြန်ပွင့်ပါမယ်။ သေချာပါသလား?", "If a leader leaves, this match is voided, every lock is refunded, and the lobby reopens. Are you sure?")
                      : L(lang, "ထွက်ရင် lock ထားတဲ့ coin အပြည့် ပြန်ရပြီး slot ပြန်လွတ်ပါမယ်။ သေချာပါသလား?", "Leaving refunds your locked coins in full and frees the slot. Are you sure?")}
                  </p>
                  <div className="mt-2 flex gap-2">
                    <button type="button" className="flex-1 rounded-xl bg-[#fb4d6d] py-2 text-[13px] font-bold text-white disabled:opacity-40" disabled={leaveMut.isPending} onClick={() => leaveMut.mutate()}>
                      🚪 {L(lang, "ထွက်မယ်", "Leave")}
                    </button>
                    <button type="button" className={`${btnGhost} flex-1 py-2`} onClick={() => setConfirmLeave(false)}>
                      {L(lang, "မထွက်တော့ပါ", "Stay")}
                    </button>
                  </div>
                </div>
              ) : (
                <button type="button" className={`${btnGhost} mx-auto mt-3 block px-4 py-2 text-[12px]`} onClick={() => setConfirmLeave(true)}>
                  🚪 {L(lang, "Lobby မှ ထွက်မယ် (coin အပြည့် ပြန်ရမယ်)", "Leave lobby (full refund)")}
                </button>
              )
            )}
          </>
        )}
        {(effectiveStatus === "live" || effectiveStatus === "result_pending") && (
          <>
            {!m.first_result_at && unlockMs > 0 && !unlocked && (
              <div className="mx-auto max-w-md rounded-xl border border-amber-400/40 bg-amber-400/10 px-3 py-3">
                <p className="font-semibold text-amber-200">⏱️ {L(lang, "ရလဒ်တင်ရန် ကျန်ချိန်", "Time until you can submit the result")}</p>
                <p className="text-[36px] font-black leading-tight text-amber-300">{fmtElapsed(unlockMs - now)}</p>
                <p className="text-[11px] text-[var(--dim)]">{L(lang, "ပွဲစပြီး ၆ မိနစ်ပြည့်မှ ရလဒ် တင်နိုင်ပါတယ် (ပုံသေ စည်းကမ်း)", "Results unlock exactly 6 minutes after the match starts (fixed rule)")}</p>
              </div>
            )}
            {!m.first_result_at && unlocked && (
              <p className="text-[18px] font-extrabold text-emerald-300">🔓 {L(lang, "ရလဒ်တင်လို့ ရပါပြီ", "You can submit the result now")}</p>
            )}
            {!m.first_result_at && unlockMs === 0 && (
              <p className="text-[15px] font-bold text-emerald-300">✅ {L(lang, "နှစ်ယောက်လုံး Ready ဖြစ်ပါပြီ — ပွဲစနေပါပြီ…", "Both players are Ready — the match is starting…")}</p>
            )}
            {startedMs > 0 && (
              <>
                <p className="mt-2 text-[var(--dim)]">{L(lang, "ပွဲ ကြာချိန် (server timer)", "Match time (server)")}</p>
                <p className="text-[22px] font-black text-[#f3d27a]">{fmtElapsed(now - startedMs)}</p>
              </>
            )}
            <p className="mt-1 text-[11px] text-[var(--dim)]">
              A: {m.a_result ? `တင်ပြီး (${m.a_result})` : "မတင်ရသေး"} • B: {m.b_result ? `တင်ပြီး (${m.b_result})` : "မတင်ရသေး"}
            </p>
            {m.status === "result_pending" && m.second_result_deadline && isParticipant && (() => {
              const oppSubmitted = isA ? m.b_result : m.a_result;
              const left = new Date(m.second_result_deadline).getTime() - now;
              if (mySubmitted && !oppSubmitted) {
                return (
                  <p className="mx-auto mt-2 max-w-md rounded-lg border border-[#caa12f66] bg-[#e9c767]/10 p-2 text-[12px] font-semibold text-amber-100">
                    ⏰ {L(lang, `သင် တင်ပြီးပါပြီ — Opponent က ${fmtClock(left)} အတွင်း မတင်ရင် သင် အနိုင်ရပါမယ်`, `You submitted — if your opponent doesn't submit within ${fmtClock(left)}, you win automatically`)}
                  </p>
                );
              }
              if (!mySubmitted && oppSubmitted) {
                return (
                  <p className="mx-auto mt-2 max-w-md rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-[12px] font-semibold text-amber-200">
                    ⚠️ {L(lang, `Opponent တင်ပြီးပါပြီ — သင် ${fmtClock(left)} အတွင်း မတင်ရင် Opponent အနိုင်ရပါမယ်။ အခု တင်ပါ။`, `Your opponent submitted — submit within ${fmtClock(left)} or they win automatically. Submit now.`)}
                  </p>
                );
              }
              return null;
            })()}
          </>
        )}
        {m.status === "completed" && m.finish_reason === "draw" ? (
          <p className="text-[16px] font-extrabold text-sky-300">
            🤝 {L(lang, "သရေ", "Draw")} — {L(lang, "နှစ်ဖက်စလုံး ဝေစု ခွဲရရှိပါတယ်", "the pot was split between both sides")}
          </p>
        ) : m.status === "completed" && (
          <p className="text-[16px] font-extrabold text-amber-300">
            🏆 {L(lang, "အနိုင်ရသူ", "Winner")}: {m.winner_id === m.player_a.id ? m.player_a.name : m.player_b.name}
          </p>
        )}
        {m.status === "completed" && m.finish_reason === "forfeit_ready" && (
          <p className="mx-auto mt-2 max-w-md rounded-lg border border-rose-400/50 bg-rose-500/15 p-2 text-[12px] font-bold text-rose-200">
            ⏳ {L(lang, "Ready မနှိပ်လို့ အရှုံးသတ်မှတ် (forfeit)", "Decided by ready-forfeit")}
          </p>
        )}
        {m.status === "completed" && (
          <div className="mx-auto mt-2 max-w-md rounded-lg bg-[var(--surface-alt)] p-2 text-left text-[12px] text-[var(--dim)]">
            <div className="flex items-center gap-2">
              <RoleArtImg heroRule={m.hero_rule} size={28} />
              <p>🔖 {m.code} • {matchDescriptor(lang, m)}</p>
            </div>
            <p>{L(lang, "ကြေး", "Stake")}: {m.stake.toLocaleString()} 🪙 • {L(lang, "အိုး (pot)", "Pot")}: {m.pot.toLocaleString()} 🪙 • {L(lang, "ဝန်ဆောင်ခ", "Fee")}: {m.fee_amount.toLocaleString()} 🪙</p>
            <p>{L(lang, "ဖန်တီးချိန်", "Created")}: {fmtDate(m.created_at)}{m.started_at ? ` • ${L(lang, "စတင်ချိန်", "Started")}: ${fmtDate(m.started_at)}` : ""}{m.completed_at ? ` • ${L(lang, "ပြီးဆုံးချိန်", "Finished")}: ${fmtYangon(m.completed_at)}` : ""}</p>
            <p>{m.player_a.name}: {m.a_result ? (m.a_result === "win" ? L(lang, "အနိုင် တင်ထား", "submitted Win") : L(lang, "အရှုံး တင်ထား", "submitted Lose")) : L(lang, "ရလဒ် မတင်ခဲ့", "no result submitted")} • {m.player_b.name}: {m.b_result ? (m.b_result === "win" ? L(lang, "အနိုင် တင်ထား", "submitted Win") : L(lang, "အရှုံး တင်ထား", "submitted Lose")) : L(lang, "ရလဒ် မတင်ခဲ့", "no result submitted")}</p>
            {m.participants.length > 0 && (
              <p>{L(lang, "တစ်ဦးချင်း ရငွေ", "Per-player payout")}: {m.participants.filter((pt) => pt.state === "paid").map((pt) => `${[...m.team_a_roster, ...m.team_b_roster].find((r) => r.player.id === pt.player_id)?.player.name ?? `#${pt.player_id}`} +${pt.payout_amount.toLocaleString()} 🪙`).join(", ") || "—"}</p>
            )}
            {m.participants.length === 0 && (m.finish_reason === "draw"
              ? <p>{L(lang, "တစ်ဦးချင်း ရငွေ (သရေ)", "Per-player payout (draw)")}: +{Math.floor((m.pot - m.fee_amount) / 2).toLocaleString()} 🪙</p>
              : <p>{L(lang, "အနိုင်ရသူ ရငွေ", "Winner payout")}: +{m.per_winner_share.toLocaleString()} 🪙</p>)}
          </div>
        )}
        {m.status === "disputed" && (
          <p className="text-orange-300">
            ⚠️ {L(lang, "Dispute ဖြစ်နေပါတယ် — coin တွေ lock ထားဆဲပါ။ Admin က screenshot စစ်ပြီး ဆုံးဖြတ်ပါမယ်။", "Under dispute — coins stay locked until an admin reviews the evidence.")}
          </p>
        )}
        {m.status === "cancelled" && <p className="text-[var(--dim)]">{L(lang, "ဒီ match ကို cancel လုပ်ထားပါတယ် — coin ပြန်အမ်းပြီးပါပြီ။", "This match was cancelled and refunded.")}</p>}
        {isParticipant && ["ready_check", "live", "result_pending"].includes(m.status) && (
          <div className="mt-3">
            <div className="flex flex-wrap gap-2">
              <button type="button" className={`${btnPrimary} glow-cyan flex-1 py-2.5 text-[14px]`}
                onClick={() => document.getElementById("match-chat")?.scrollIntoView({ behavior: "smooth", block: "start" })}>
                💬 {L(lang, "ပွဲထဲဝင်မယ် — Chat မှာ စကားပြောရန်", "Enter match — go to chat")}
              </button>
              {/* Cancel exists ONLY before anyone presses Ready — Ready is
                  a commitment (the server rejects it too). Batch 45
                  (20:30): in the lobby phase (ready_check) cancel is
                  HOST-ONLY — only the challenge creator sees this
                  button; everyone else's exit is Leave. Live matches
                  keep the existing both-leaders behaviour. */}
              {!(m.a_ready || m.b_ready) && (m.status !== "ready_check" || isA) && (
                <button type="button" className={btnDanger} disabled={cancelMut.isPending} onClick={() => cancelMut.mutate()}>
                  {L(lang, "Match Cancel (refund)", "Cancel match (refund)")}
                </button>
              )}
            </div>
            {(m.a_ready || m.b_ready) && (
              <p className="mt-1.5 text-[11px] text-[var(--dim)]">🔒 {L(lang, "Ready နှိပ်ပြီးသား ပွဲ — ဖျက်လို့ မရတော့ပါ၊ ဆော့ကို ဆော့ရပါမယ်", "A player has pressed Ready — this match can no longer be cancelled")}</p>
            )}
          </div>
        )}
      </div>

      {/* Result submit — Batch 40: Victory / Defeat plus a secondary
          Dispute button in the SAME row (Batch 36 had removed it;
          restored smaller/faded so it is not mistaken for Win/Lose).
          Tapping Dispute opens an inline form that REQUIRES a reason
          + 1–10 screenshots before anything is filed — no
          accidental-tap dispute. A dispute ALSO opens automatically
          when the two sides' results differ. Still no report action
          at this step: the report card below appears only once a
          dispute is open (or the match has completed). Win/Lose
          REQUIRE exactly one screenshot (a fresh pick, or the side's
          already-stored evidence). */}
      {isParticipant && (effectiveStatus === "live" || effectiveStatus === "result_pending") && !mySubmitted && (
        <div className={`${cardCls} mt-3`}>
          <p className="font-bold">{L(lang, "ရလဒ် တင်ရန်", "Submit result")}</p>
          <div className="mt-2 flex gap-2">
            <button type="button" onClick={() => setMyResult("win")}
              className={`neon-btn flex-1 rounded-lg py-2.5 font-bold ${myResult === "win" ? "bg-emerald-500 text-white" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}>
              🏆 {L(lang, "နိုင်တယ်", "Victory")}
            </button>
            <button type="button" onClick={() => setMyResult("lose")}
              className={`neon-btn flex-1 rounded-lg py-2.5 font-bold ${myResult === "lose" ? "bg-[#fb4d6d] text-white" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}>
              {L(lang, "ရှုံးတယ်", "Defeat")}
            </button>
            <button type="button" aria-expanded={showResultDispute} onClick={() => setShowResultDispute((v) => !v)}
              className={`neon-btn shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] px-2.5 py-2 text-[11px] font-semibold text-[var(--dim)] opacity-70 ${showResultDispute ? "opacity-100 ring-1 ring-[var(--border)]" : ""}`}>
              ⚖️ {L(lang, "အငြင်းပွား", "Dispute")}
            </button>
          </div>
          {showResultDispute && (
            <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)]/50 p-2.5">
              <p className="text-[12px] font-semibold">⚖️ {L(lang, "Dispute တင်ရန်", "File a dispute")}</p>
              <p className="mt-0.5 text-[11px] text-[var(--dim)]">{L(lang, "အကြောင်းပြချက် နဲ့ သက်သေ Screenshot မဖြစ်မနေ လိုပါတယ် — Admin က စစ်ပြီး ဆုံးဖြတ်ပါမယ်။", "A reason and evidence screenshots are required — an admin will review and decide.")}</p>
              {disputeForm}
            </div>
          )}
          <label className="mt-2 block">
            <span className="text-[var(--dim)]">{L(lang, "Screenshot သက်သေ (မဖြစ်မနေ — ၁ ပုံ)", "Screenshot evidence (required — exactly 1)")}</span>
            <input aria-label="Screenshot evidence" type="file" accept="image/*" className={inputCls}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (f) {
                  const verr = validateImageFile(f, lang);
                  if (verr) { toastError(verr); return; }
                  setEvidence(await fileToB64(f));
                }
              }} />
          </label>
          {evidence && <p className="mt-1 text-emerald-300">📎 Screenshot ရွေးပြီးပါပြီ</p>}
          {!evidence && myStoredEvidence && <p className="mt-1 text-emerald-300">📎 {L(lang, "သက်သေ တင်ပြီးသားပါ — အသစ် ရွေးရင် အစားထိုးပါမယ်", "Evidence already on file — picking a new one replaces it")}</p>}
          <button type="button" className={`${btnPrimary} mt-2 w-full`} disabled={!unlocked || resultMut.isPending || (!evidence && !myStoredEvidence)}
            onClick={() => resultMut.mutate()}>
            {unlocked ? L(lang, "ရလဒ် တင်မည်", "Submit result") : `🔒 ${fmtElapsed(unlockMs - now)}`}
          </button>
          <p className="mt-2 text-[11px] text-[var(--dim)]">{L(lang, "နှစ်ဖက် တင်တဲ့ ရလဒ် မတူရင် Dispute အလိုအလျောက် ပွင့်ပြီး Admin က စစ်ဆေးပါမယ်။", "If the two sides submit different results, a dispute opens automatically for admin review.")}</p>
        </div>
      )}
      {/* Second side filing: while the match is disputed, a leader who
          has not filed yet can still attach their own screenshots. */}
      {isParticipant && m.status === "disputed" && !iFiledDispute && (
        <div className={`${cardCls} mt-3`}>
          <p className="font-bold">⚖️ {L(lang, "သင့်ဘက်မှ Dispute သက်သေ တင်ရန်", "File your side's dispute evidence")}</p>
          <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "ဒီ match က Dispute ဖြစ်နေပါတယ် — သင့်ဘက်က သက်သေ Screenshot ၁–၁၀ ပုံ တင်နိုင်ပါတယ်။", "This match is under dispute — you can attach 1–10 screenshots for your side.")}</p>
          {disputeForm}
        </div>
      )}
      {(m.a_evidence_url || m.b_evidence_url) && (
        <div className={`${cardCls} mt-3`}>
          <p className="font-bold">{L(lang, "တင်ထားသော သက်သေ", "Submitted evidence")}</p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {m.a_evidence_url && <img src={privBlobUrl(m.a_evidence_url)} alt={`${m.player_a.name} evidence screenshot`} className="w-full rounded-lg" />}
            {m.b_evidence_url && <img src={privBlobUrl(m.b_evidence_url)} alt={`${m.player_b.name} evidence screenshot`} className="w-full rounded-lg" />}
          </div>
        </div>
      )}
      {(q.data?.disputes ?? []).length > 0 && (
        <div className={`${cardCls} mt-3`}>
          <p className="font-bold">⚖️ {L(lang, "Dispute သက်သေများ", "Dispute filings")}</p>
          <div className="mt-2 grid gap-3">
            {(q.data?.disputes ?? []).map((d) => (
              <div key={d.id}>
                <p className="text-[12px] font-semibold">{d.filer_name} • {L(lang, "အသင်း", "Team")} {d.side} • {fmtDate(d.created_at)}</p>
                {!!d.reason && <p className="mt-0.5 text-[12px] text-[var(--dim)]">📝 {d.reason}</p>}
                <div className="mt-1 grid grid-cols-3 gap-1.5">
                  {d.evidence_urls.map((u, i) => (
                    <img key={i} src={privBlobUrl(u)} alt={`${d.filer_name} dispute screenshot ${i + 1}`} className="w-full rounded-lg" />
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Voice chat — WebRTC peer-to-peer */}
      <div className={`${cardCls} mt-3`}>
        <audio ref={remoteAudioRef} autoPlay aria-hidden="true" className="hidden" />
        <div className="flex items-center gap-2">
          <span className="text-[#f3d27a]"><Icon d={I.mic} /></span>
          <p className="flex-1 font-bold">{L(lang, "Voice Chat (WebRTC)", "Voice Chat (WebRTC)")}</p>
          {voiceOn && (
            <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold text-white ${connState === "connected" ? "bg-emerald-500" : connState === "failed" ? "bg-rose-600" : "bg-amber-500"}`}>
              {connState === "connected" ? "CONNECTED" : connState === "failed" ? L(lang, "မချိတ်နိုင်ပါ — Reconnect နှိပ်ပါ", "FAILED — TAP RECONNECT") : connState.toUpperCase()}
            </span>
          )}
        </div>
        {voiceOn && (
          <div className="mt-2 flex items-center gap-3 text-[12px]">
            <span className={`flex items-center gap-1.5 ${speaking && !muted ? "text-emerald-300" : "text-[var(--dim)]"}`}>
              <span className={`h-2.5 w-2.5 rounded-full ${speaking && !muted ? "live-dot bg-emerald-400" : "bg-slate-500"}`} />
              {L(lang, "သင် ပြောနေတယ်", "You")}
            </span>
            <span className={`flex items-center gap-1.5 ${remoteSpeaking ? "text-emerald-300" : "text-[var(--dim)]"}`}>
              <span className={`h-2.5 w-2.5 rounded-full ${remoteSpeaking ? "live-dot bg-emerald-400" : "bg-slate-500"}`} />
              {opponent?.name ?? ""}
            </span>
          </div>
        )}
        <div className="mt-2 flex flex-wrap gap-2">
          {!voiceOn ? (
            <button type="button" className={btnPrimary} disabled={!isParticipant} onClick={() => startVoice()}>
              🎙️ {L(lang, "Voice ဝင်ရန် (mic ခွင့်ပြုရပါမယ်)", "Join voice (mic permission needed)")}
            </button>
          ) : (
            <>
              <button type="button" className={btnDanger} onClick={() => stopVoice(true)}>
                {L(lang, "ထွက်ရန်", "Leave")}
              </button>
              <button type="button" className={btnGhost} onClick={toggleMute} aria-label="Toggle mute">
                {muted ? "🔇 Muted" : "🎙️ Mic on"}
              </button>
              <button type="button" className={btnGhost} onClick={() => startVoice(true)} aria-label="Reconnect voice">
                🔄 Reconnect
              </button>
            </>
          )}
        </div>
        {voiceStatus && <p className={`mt-1 text-[11px] ${voiceOn && connState === "failed" ? "font-bold text-rose-300" : "text-[var(--dim)]"}`}>{voiceStatus}</p>}
        {!isParticipant && <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Voice ကို match ထဲက player နှစ်ယောက်ပဲ သုံးနိုင်ပါတယ်", "Only the two match players can use voice")}</p>}
      </div>

      {/* Mini chat */}
      <div id="match-chat" className={`${cardCls} mt-3 scroll-mt-3`}>
        <p className="font-bold">💬 {L(lang, "Mini Chat — ကစားသမား အချင်းချင်း စကားပြောရန်", "Mini Chat — talk with your opponent")}</p>
        <div className="mt-2 grid max-h-64 gap-1.5 overflow-y-auto">
          {q.data?.chat.length === 0 && <p className="text-[var(--dim)]">{L(lang, "စာတို မရှိသေးပါ", "No messages yet")}</p>}
          {q.data?.chat.map((c) => (
            <div key={c.id} className={`flex max-w-[85%] items-start gap-1.5 ${me && c.sender_id === me.id ? "justify-self-end flex-row-reverse" : "justify-self-start"}`}>
              <Avatar name={c.sender_name} color={c.sender_avatar_color} size={24} imageUrl={c.sender_avatar_url} />
              <div className={`rounded-xl px-2.5 py-1.5 ${me && c.sender_id === me.id ? "bg-[#2563eb]/35" : "bg-[var(--surface-alt)]"}`}>
                <p className="text-[10px] text-[var(--dim)]">{c.sender_name} • {fmtDate(c.created_at)}</p>
                <p>{c.text}</p>
              </div>
            </div>
          ))}
        </div>
        {amInMatch && (
          <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (!chatText.trim()) { setMsg(L(lang, "စာတို အရင် ရေးပါ", "Write a message first")); return; } chatMut.mutate(); }}>
            <input aria-label="Chat message" {...FIELDS.sendChat.text} className={inputCls} value={chatText} onChange={(e) => setChatText(e.target.value)} placeholder={L(lang, "စာရေးရန်…", "Type a message…")} />
            <button type="submit" className={btnPrimary} aria-label="Send message" disabled={chatMut.isPending}>
              <Icon d={I.send} className="h-4 w-4" />
            </button>
          </form>
        )}
      </div>

      {/* Report — Batch 36: NOT reachable from the result step. It
          appears only once a dispute is open (mismatched results) or
          the match has completed — never while a side still has to
          submit its win/loss result. */}
      {isParticipant && ["disputed", "completed"].includes(m.status) && (
        <div className={`${cardCls} mt-3`}>
          <p className="font-bold">🚩 {L(lang, "Opponent ကို Report လုပ်ရန်", "Report opponent")}</p>
          <div className="mt-2 grid gap-2">
            <ThemedSelect label="Report reason" value={reportReason} onChange={(v) => setReportReason(v)}
              options={REPORT_REASONS.map((r) => ({ value: r, label: r }))} />
            <input aria-label="Report detail" {...FIELDS.createReport.detail} className={inputCls} value={reportDetail} onChange={(e) => setReportDetail(e.target.value)} placeholder={L(lang, "အသေးစိတ် (ရှိရင်)", "Details (optional)")} />
            <label className="block">
              <span className="text-[var(--dim)]">{L(lang, "Screenshot (ရှိရင်)", "Screenshot (optional)")}</span>
              <input aria-label="Report screenshot" type="file" accept="image/*" className={inputCls}
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (!f) return;
                  const verr = validateImageFile(f, lang);
                  if (verr) { toastError(verr); return; }
                  setReportShot(await fileToB64(f));
                }} />
            </label>
            {reportShot && <p className="text-emerald-300">📎 Screenshot ရွေးပြီးပါပြီ</p>}
            <button type="button" className={btnGhost} disabled={reportMut.isPending} onClick={() => reportMut.mutate(opponent?.name ?? "")}>
              {L(lang, "Report ပို့မည်", "Send report")} — {opponent?.name ?? ""}
            </button>
            {caseCode && <p className="text-emerald-300">{L(lang, "Report လက်ခံရပါပြီ။ Case ID", "Report received. Case ID")}: <b>{caseCode}</b></p>}
            {holdNote && <p className="text-amber-300">⏸️ {holdNote}</p>}
          </div>
        </div>
      )}
      </div>
    </div>
  );
}

/* ---------- Wallet ---------- */

function WalletView({ lang, me, settings }: {
  lang: Lang;
  me: Player | null;
  settings: Settings;
}) {
  const qc = useQueryClient();
  const [customCoins, setCustomCoins] = useState(100);
  const [customPrice, setCustomPrice] = useState("");
  const [senderName, setSenderName] = useState("");
  const [selLabel, setSelLabel] = useState("");
  const [msg, setMsg] = useState("");
  const [payMethod, setPayMethod] = useState<"kpay" | "wave">("kpay");
  const [proofKey, setProofKey] = useState("");
  const [proofUrl, setProofUrl] = useState("");
  const [proofBusy, setProofBusy] = useState(false);
  const [proofErr, setProofErr] = useState("");
  const [wdCoins, setWdCoins] = useState(0);
  const [wdMethod, setWdMethod] = useState<"kpay" | "wave">("kpay");
  const [wdPhone, setWdPhone] = useState("");
  const [wdAcctName, setWdAcctName] = useState("");
  const [wdConfirm, setWdConfirm] = useState(false);
  const [wdMsg, setWdMsg] = useState("");
  const wallet = useQuery({
    queryKey: ["wallet", me?.id],
    queryFn: () => api.getWallet({ player_id: me!.id }),
    enabled: !!me,
    refetchInterval: 8000,
  });
  const methods = ([
    { id: "kpay" as const, name: "KBZPay", phone: settings.kpay_phone, acctName: settings.kpay_name, qr: settings.kpay_qr },
    { id: "wave" as const, name: "Wave Pay", phone: settings.wave_phone, acctName: settings.wave_name, qr: settings.wave_qr },
  ]).filter((m) => m.phone || m.qr);
  const paymentConfigured = methods.length > 0;
  const activeMethod = methods.find((m) => m.id === payMethod) ?? methods[0];
  const proofMut = useMutation({
    mutationFn: async (f: File) => {
      const { b64, mime } = await fileToB64(f);
      return api.uploadPurchaseProof({ player_id: me!.id, image_base64: b64, image_mime: mime });
    },
    onSuccess: (r) => {
      setProofBusy(false);
      if (r.ok) { setProofKey(r.proof_key); setProofUrl(r.proof_url); setProofErr(""); }
      else { setProofErr(r.error); toastError(r.error); }
    },
    onError: () => { setProofBusy(false); setProofErr(L(lang, "ပုံ တင်လို့ မရပါ — ပြန်ကြိုးစားပါ", "Upload failed — try again")); },
  });
  const buyMut = useMutation({
    mutationFn: (args: { coins: number; label: string }) =>
      api.buyCoins({ player_id: me!.id, coins: args.coins, label: args.label, sender_name: senderName.trim(), proof_key: proofKey }),
    onSuccess: (r) => {
      setMsg(r.ok
        ? L(lang, `တောင်းဆိုချက် ပို့ပြီးပါပြီ (Request #${r.request_id}) — Owner/Admin အတည်ပြုပြီးမှ coin ရောက်ပါမယ်။`, `Request #${r.request_id} sent — coins arrive only after the Owner approves it.`)
        : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) { setProofKey(""); setProofUrl(""); setSenderName(""); }
      qc.invalidateQueries();
    },
  });
  const wdMut = useMutation({
    mutationFn: () => api.requestWithdraw({ player_id: me!.id, coins: wdCoins, method: wdMethod, payout_phone: wdPhone.trim(), payout_account_name: wdAcctName.trim() }),
    onSuccess: (r) => {
      setWdMsg(r.ok
        ? L(lang, `ငွေထုတ် တောင်းဆိုချက် ပို့ပြီးပါပြီ — ${r.net_kyat.toLocaleString()} ကျပ် ရပါမယ်။ Admin ပေးပြီးရင် အကြောင်းကြားပါမယ်။`, `Withdrawal sent — you will receive ${r.net_kyat.toLocaleString()} Ks once the admin pays.`)
        : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) { setWdConfirm(false); setWdCoins(0); setWdAcctName(""); }
      qc.invalidateQueries();
    },
  });
  // Batch 44: never auto-reload over a half-filled money form (proof
  // uploaded, sender / payout details typed, withdraw confirm open)
  // or an in-flight top-up / withdraw / proof-upload submission.
  useUpdateBlocker("wallet-submitting", proofBusy || proofMut.isPending || buyMut.isPending || wdMut.isPending);
  useUpdateBlocker("wallet-form",
    wdConfirm || proofKey !== "" || senderName.trim() !== "" || wdPhone.trim() !== "" || wdAcctName.trim() !== "");
  if (!me) return <p className="text-[var(--dim)]">{L(lang, "Wallet သုံးရန် အကောင့် အရင် ဖွင့်ပါ (Home)။", "Create an account first (Home).")}</p>;
  const p = wallet.data?.player ?? me;
  const feeRows = (["1v1", "classic", "brawl"] as const).map((a) => ({
    arena: a,
    type: settings[`fee_${a}_type` as keyof Settings] as string,
    value: settings[`fee_${a}_value` as keyof Settings] as string,
  }));
  const matchedPkg = settings.packages.find((pk) => pk.coins === customCoins);
  const topupLabel = selLabel || (matchedPkg
    ? `Package ${matchedPkg.coins} coins — ${matchedPkg.price.toLocaleString()} ကျပ်`
    : `Custom ${customCoins} coins${customPrice ? ` — ${customPrice}` : ""}`);
  const canBuy = customCoins >= settings.topup_min_coins && customCoins <= settings.topup_max_coins
    && senderName.trim() !== ""
    && (!paymentConfigured || proofKey !== "") && !buyMut.isPending;
  const rate = settings.coin_rate_kyat;
  const wdGross = wdCoins * rate;
  const wdFee = Math.floor((wdGross * Math.min(100, Math.max(0, settings.withdraw_fee_percent))) / 100);
  const wdNet = wdGross - wdFee;
  const wdPhoneOk = /^\+?\d{7,15}$/.test(wdPhone.replace(/[\s-]/g, ""));
  // Same account-name rule the server enforces (Batch 6): ≥3 chars,
  // letters (incl. Myanmar) + spaces, not mostly digits, no symbols.
  const wdAcctTrim = wdAcctName.trim();
  const wdAcctLetters = (wdAcctTrim.match(/\p{L}/gu) ?? []).length;
  const wdAcctDigits = (wdAcctTrim.match(/\d/g) ?? []).length;
  const wdAcctOk = wdAcctTrim.length >= 3 && !/[^\p{L}\p{M}\d\s.'-]/u.test(wdAcctTrim)
    && wdAcctLetters >= 3 && wdAcctDigits <= wdAcctLetters;
  // Batch 41: a withdrawal must leave at least withdraw_min_coins in
  // the account (server enforces the same rule in requestWithdraw).
  // Batch 47: a per-player min_keep_balance (Owner/Admin-set) overrides
  // the global keep amount for this player; null = global rule. The
  // minimum withdrawal AMOUNT below stays the global setting.
  const wdKeep = p.min_keep_balance ?? settings.withdraw_min_coins;
  const wdMax = Math.max(0, p.balance - wdKeep);
  const wdValid = rate > 0 && wdCoins >= settings.withdraw_min_coins && wdCoins <= wdMax && wdPhoneOk && wdAcctOk;
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={pageArtSrc(settings, "wallet_bg", wallGateArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      <h2 className="text-[16px] font-extrabold">🪙 {L(lang, "Coin Wallet", "Coin Wallet")}</h2>
      <div className="glow-gold mt-3 rounded-2xl border border-amber-400/40 bg-gradient-to-br from-[#2a2110] to-[var(--surface)] p-4">
        <p className="text-[var(--dim)]">{L(lang, "သုံးနိုင်သော Coin", "Available balance")}</p>
        <p className="text-[30px] font-black text-amber-300">🪙 {p.balance.toLocaleString()}</p>
        <div className="mt-1 flex flex-wrap gap-4 text-[12px]">
          <span>🔒 {L(lang, "Lock ထားသည်", "Locked")}: <b>{p.locked_coins.toLocaleString()}</b></span>
          {p.held_coins > 0 && (
            <span>⏸️ {L(lang, "ထိန်းထားငွေ", "Held")}: <b>{p.held_coins.toLocaleString()}</b></span>
          )}
          <span>{L(lang, "စုစုပေါင်း", "Total")}: <b>{(p.balance + p.locked_coins + p.held_coins).toLocaleString()}</b></span>
        </div>
        {p.held_coins > 0 && (
          <p className="mt-1 text-[11px] text-amber-200/90">{L(lang, "Report case စစ်ဆေးနေစဉ် coin အချို့ကို ခေတ္တ ထိန်းထားပါသည် — case ပြီးဆုံးမှ ပြန်လွှတ်/လွှဲပေးပါမည်။", "Some coins are temporarily held while a report case is reviewed — they are released or transferred when the case closes.")}</p>
        )}
        <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Match လက်ခံတာနဲ့ stake ကို lock လုပ်ပါတယ်။ Cancel ဆို refund ပြန်ရပြီး dispute ဆိုရင် admin ဆုံးဖြတ်ချက် အထိ lock ထားပါတယ်။", "Stakes lock when a match is accepted. Cancels refund; disputes stay locked until an admin decides.")}</p>
      </div>
      {/* Feature batch (item 7): Cashback Points card. */}
      <div className="mt-3 rounded-2xl border border-sky-300/40 bg-gradient-to-br from-[#0e2a3a] to-[var(--surface)] p-4">
        <p className="text-[var(--dim)]">{L(lang, "Cashback Point လက်ကျန်", "Cashback Points balance")}</p>
        <p className="text-[30px] font-black text-sky-200">⭐ {(wallet.data?.points ?? p.points).toLocaleString()}</p>
        <p className="mt-1 text-[11px] leading-relaxed text-[var(--dim)]">
          {L(lang, "Point ၁ ခု = Coin ၁ ခု တန်ဖိုးနဲ့ Diamond ဝယ်ရန် နဲ့ ပြိုင်ပွဲ ဝင်ကြေး အတွက် သုံးနိုင်ပါတယ်။ Point ကို ငွေ ထုတ်လို့ မရပါ၊ တခြားသူကို လွှဲလို့ မရပါ၊ Coin အဖြစ် ပြန်ပြောင်းလို့ မရပါ။", "1 Point = 1 coin of value, spendable on Diamond packages and tournament entry fees. Points cannot be withdrawn, cannot be transferred to anyone, and cannot be converted back to coins.")}
        </p>
        {wallet.data && wallet.data.strikes > 0 && (
          <p className="mt-1 text-[11px] font-bold text-orange-300">⚠️ {L(lang, "ပစ်ဒဏ်", "Strikes")}: {wallet.data.strikes}/3 — {L(lang, "၃ ခု ပြည့်ရင် အကောင့် ပိတ်ပြီး လက်ကျန် coin သိမ်းပါတယ်", "at 3 the account is banned and its coin balance is forfeited")}</p>
        )}
      </div>
      {msg && <p className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2">{msg}</p>}

      <SectionTitle>{L(lang, "Coin ဝယ်ရန် (Top up)", "Buy coins (top up)")}</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {settings.packages.map((pk) => (
          <button key={pk.coins} type="button"
            className={`neon-btn rounded-2xl border p-3 text-left ${customCoins === pk.coins ? "border-amber-400 bg-amber-400/10" : "border-[var(--border)] bg-[var(--surface)]"}`}
            onClick={() => { setCustomCoins(pk.coins); setSelLabel(`Package ${pk.coins} coins — ${pk.price.toLocaleString()} ကျပ်`); }}>
            <p className="text-[18px] font-black text-amber-300">🪙 {pk.coins.toLocaleString()}</p>
            <p className="text-[var(--dim)]">{pk.price.toLocaleString()} {L(lang, "ကျပ်", "MMK")}</p>
            <p className="mt-1 text-[11px] font-bold text-[#f3d27a]">{customCoins === pk.coins ? L(lang, "✓ ရွေးထားသည်", "✓ Selected") : L(lang, "ရွေးမည်", "Select")}</p>
          </button>
        ))}
      </div>
      <div className={`${cardCls} mt-3`}>
        <div className="grid grid-cols-2 gap-2">
          <label className="block">
            <span className="text-[var(--dim)]">Coins</span>
            <input aria-label="Custom coins" {...FIELDS.buyCoins.coins} className={inputCls} value={customCoins}
              onChange={(e) => { setCustomCoins(Number(e.target.value) || 0); setSelLabel(""); }} />
          </label>
          <label className="block">
            <span className="text-[var(--dim)]">{L(lang, "မှတ်ချက် / ကျပ်ဈေး", "Note / price")}</span>
            <input aria-label="Custom price note" className={inputCls} value={customPrice} onChange={(e) => setCustomPrice(e.target.value)} placeholder="e.g. 1000 ကျပ်" />
          </label>
        </div>
        <p className="mt-1 text-[11px] text-[var(--dim)]">
          {L(lang, `အနည်းဆုံး ${settings.topup_min_coins.toLocaleString()} coins — အများဆုံး ${settings.topup_max_coins.toLocaleString()} coins`, `Min ${settings.topup_min_coins.toLocaleString()} — max ${settings.topup_max_coins.toLocaleString()} coins`)}
          {matchedPkg ? ` • ≈ ${matchedPkg.price.toLocaleString()} ${L(lang, "ကျပ်", "MMK")}` : ""}
        </p>

        {paymentConfigured && activeMethod && (
          <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
            <p className="font-bold">{L(lang, "၁။ ငွေ လွှဲပါ", "1. Pay first")}</p>
            {methods.length > 1 && (
              <div className="mt-2 flex gap-2">
                {methods.map((m) => (
                  <button key={m.id} type="button" className={m.id === activeMethod.id ? btnPrimary : btnGhost}
                    onClick={() => setPayMethod(m.id)}>{m.name}</button>
                ))}
              </div>
            )}
            <div className="mt-2 flex items-start gap-3">
              {activeMethod.qr && <img src={activeMethod.qr} alt={`${activeMethod.name} QR code`} className="h-28 w-28 rounded-lg border border-[var(--border)] bg-white object-contain" />}
              <div className="min-w-0">
                {/* With an admin-set account name the line reads
                    "KBZPay · <phone> · <name>" so the player can verify
                    the transfer target; empty name = exactly as before. */}
                <p className="font-bold">
                  {activeMethod.acctName
                    ? `${activeMethod.name} · ${activeMethod.phone} · ${activeMethod.acctName}`
                    : activeMethod.name}
                </p>
                {activeMethod.phone && (
                  <p className="mt-0.5 flex items-center gap-2 text-[13px]">
                    <span className="font-mono">{activeMethod.phone}</span>
                    <CopyBtn value={activeMethod.phone} label={`${activeMethod.name} phone`} />
                  </p>
                )}
                <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "ဒီနံပါတ်/QR ကို ငွေလွှဲပြီးမှ အောက်မှာ screenshot တင်ပါ။", "Pay to this number/QR, then upload the screenshot below.")}</p>
              </div>
            </div>
            <p className="mt-3 font-bold">{L(lang, "၂။ ငွေလွှဲ Screenshot တင်ပါ", "2. Upload the payment screenshot")}</p>
            {proofUrl ? (
              <div className="mt-2 flex items-start gap-2">
                <img src={privBlobUrl(proofUrl)} alt="Payment screenshot preview" className="max-h-44 rounded-lg border border-[var(--border)]" />
                <div className="grid gap-1.5">
                  <p className="text-[12px] text-emerald-300">✓ {L(lang, "တင်ပြီးပါပြီ", "Uploaded")}</p>
                  <button type="button" className={btnGhost} onClick={() => { setProofKey(""); setProofUrl(""); }}>
                    {L(lang, "ပြန်တင်မည်", "Replace")}
                  </button>
                </div>
              </div>
            ) : (
              <label className={`${btnGhost} mt-2 inline-block cursor-pointer`}>
                {proofBusy ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "📷 Screenshot ရွေးရန်", "📷 Choose screenshot")}
                <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={proofBusy}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (!f) return;
                    const verr = validateImageFile(f, lang);
                    if (verr) { setProofErr(verr); return; }
                    setProofErr("");
                    setProofBusy(true);
                    proofMut.mutate(f);
                  }} />
              </label>
            )}
            {proofErr && <p className="mt-1 text-[12px] text-[#fb7185]">{proofErr}</p>}
            <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Screenshot တစ်ပုံကို တစ်ခါပဲ သုံးလို့ရပါတယ် — သုံးပြီးသား ပုံ ပြန်တင်ရင် server က ငြင်းပါတယ်။", "One screenshot can fund only one request — reused images are rejected by the server.")}</p>
          </div>
        )}

        <label className="mt-3 block">
          <span className="text-[var(--dim)]">{L(lang, "ငွေလွှဲသူ အမည် (မဖြစ်မနေ)", "Sender name (required)")}</span>
          <input aria-label="Sender name" {...FIELDS.buyCoins.sender_name} className={inputCls} value={senderName} onChange={(e) => setSenderName(e.target.value)}
            placeholder={L(lang, "လွှဲခဲ့တဲ့ KPay/Wave အကောင့် နာမည်", "Name on the KPay/Wave account you sent from")} />
          <span className="mt-0.5 block text-[11px] text-[var(--dim)]">
            {L(lang, "Admin က ငွေလွှဲ ဝင်လာတာနဲ့ တိုက်စစ်နိုင်အောင် လွှဲသူ အကောင့် နာမည် အမှန် ရေးပါ။", "Write the exact account name you sent from so the admin can match the incoming transfer.")}
          </span>
        </label>
        <button type="button" className={`${btnPrimary} mt-3 w-full`} disabled={!canBuy}
          onClick={() => buyMut.mutate({ coins: customCoins, label: topupLabel })}>
          {paymentConfigured
            ? L(lang, `ငွေလွှဲပြီးပါပြီ — 🪙 ${customCoins.toLocaleString()} တောင်းဆိုမည်`, `I've paid — request 🪙 ${customCoins.toLocaleString()}`)
            : L(lang, "ဝယ်ယူမှု တောင်းဆိုမည်", "Request purchase")}
        </button>
        {senderName.trim() === "" && (
          <p className="mt-1 text-center text-[11px] text-amber-300">{L(lang, "ငွေလွှဲသူ အမည် ထည့်ပါ", "Enter the sender name")}</p>
        )}
        {paymentConfigured && !proofKey && (
          <p className="mt-1 text-center text-[11px] text-amber-300">{L(lang, "အရင် screenshot တင်ပါ", "Upload the screenshot first")}</p>
        )}
      </div>

      <SectionTitle>{L(lang, "ငွေ ထုတ်ရန် (Withdraw)", "Withdraw coins")}</SectionTitle>
      <div className={cardCls}>
        {rate <= 0 ? (
          <p className="text-[var(--dim)]">{L(lang, "ငွေထုတ် စနစ် မဖွင့်ရသေးပါ — admin က လဲနှုန်း သတ်မှတ်ပြီးမှ ထုတ်လို့ရပါမယ်။", "Withdrawals are not open yet — the admin must set the exchange rate first.")}</p>
        ) : (
          <>
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                <span className="text-[var(--dim)]">Coins</span>
                <input aria-label="Withdraw coins" {...FIELDS.requestWithdraw.coins} className={inputCls} value={wdCoins || ""}
                  onChange={(e) => { setWdCoins(Number(e.target.value) || 0); setWdConfirm(false); }} placeholder={String(settings.withdraw_min_coins)} />
              </label>
              <label className="block">
                <span className="text-[var(--dim)]">{L(lang, "လဲနှုန်း", "Rate")}</span>
                <p className="rounded-lg border border-[var(--border)] bg-[var(--surface-alt)] px-2.5 py-2">1 coin = {rate.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</p>
              </label>
            </div>
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className="block">
                <span className="text-[var(--dim)]">{L(lang, "နည်း", "Method")}</span>
                <ThemedSelect label="Withdraw method" value={wdMethod} onChange={(v) => setWdMethod(v as "kpay" | "wave")}
                  options={[
                    { value: "kpay", label: "KBZPay", color: "#38bdf8" },
                    { value: "wave", label: "Wave Pay", color: "#facc15" },
                  ]} />
              </label>
              <label className="block">
                <span className="text-[var(--dim)]">{L(lang, "လက်ခံမယ့် ဖုန်းနံပါတ် (မဖြစ်မနေ)", "Payout phone (required)")}</span>
                <input aria-label="Payout phone" {...FIELDS.requestWithdraw.payout_phone} inputMode="tel" className={inputCls} value={wdPhone} onChange={(e) => setWdPhone(e.target.value)} placeholder="09xxxxxxxxx" />
                {wdPhone.trim() !== "" && !wdPhoneOk && (
                  <span className="mt-0.5 block text-[11px] font-semibold text-[#fb7185]">
                    ⚠️ {L(lang, "ဖုန်းနံပါတ် မမှန်ပါ — ဂဏန်း ၇ လုံးမှ ၁၅ လုံး အတွင်း ထည့်ပါ", "Invalid phone number — enter 7 to 15 digits")}
                  </span>
                )}
              </label>
            </div>
            <label className="mt-2 block">
              <span className="text-[var(--dim)]">{L(lang, "လက်ခံမယ့် အကောင့် နာမည် (မဖြစ်မနေ)", "Payout account name (required)")}</span>
              <input aria-label="Payout account name" {...FIELDS.requestWithdraw.payout_account_name} className={inputCls} value={wdAcctName} onChange={(e) => { setWdAcctName(e.target.value); setWdConfirm(false); }} placeholder={L(lang, "KPay/Wave အကောင့်ပိုင်ရှင် နာမည် အမှန်", "Real name of the KPay/Wave account holder")} />
              {wdAcctTrim !== "" && !wdAcctOk && (
                <span className="mt-0.5 block text-[11px] font-semibold text-[#fb7185]">
                  ⚠️ {L(lang, "အကောင့် နာမည် အမှန် ရေးပါ — စာလုံး အနည်းဆုံး ၃ လုံး၊ သင်္ကေတ/ဂဏန်းချည်း မရပါ", "Enter the real account name — at least 3 letters, no symbols or mostly digits")}
                </span>
              )}
              <span className="mt-0.5 block text-[11px] text-[var(--dim)]">
                {L(lang, "Admin ပဲ မြင်ရပါတယ် — အများပြစာရင်းမှာ ဘယ်တော့မှ မပြပါ။ ဖုန်းနံပါတ်နဲ့ အကောင့် နာမည် ကိုက်မှ ငွေရောက်ပါမယ်။", "Only the admin sees this — it never appears in the public payouts list. The phone and account name must match for the money to arrive.")}
              </span>
            </label>
            <div className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2 text-[13px]">
              <div className="flex justify-between"><span>{L(lang, "စုစုပေါင်း", "Gross")}</span><b>{wdGross.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</b></div>
              <div className="flex justify-between"><span>{L(lang, `ဖြတ်ခ (${settings.withdraw_fee_percent}%)`, `Fee (${settings.withdraw_fee_percent}%)`)}</span><b className="text-rose-300">− {wdFee.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</b></div>
              <div className="flex justify-between border-t border-[var(--border)] pt-1"><span>{L(lang, "လက်ခံရမည့် ပမာဏ", "You receive")}</span><b className="text-emerald-300">{wdNet.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</b></div>
              <div className="flex justify-between"><span>{L(lang, "ထုတ်ပြီးနောက် လက်ကျန်", "Balance after")}</span><b className={wdCoins > 0 && p.balance - wdCoins < wdKeep ? "text-rose-300" : ""}>{Math.max(0, p.balance - wdCoins).toLocaleString()} coins</b></div>
            </div>
            <p className="mt-1 text-[11px] text-[var(--dim)]">
              {L(lang, `အနည်းဆုံး ${settings.withdraw_min_coins.toLocaleString()} coins • တစ်နေ့ အများဆုံး ${settings.withdraw_max_coins_per_day.toLocaleString()} coins • အကောင့်ထဲ အနည်းဆုံး ${wdKeep.toLocaleString()} coins ချန်ထားရမယ် — အများဆုံး ထုတ်နိုင်တာ ${wdMax.toLocaleString()} coins • တောင်းဆိုတာနဲ့ coin ကို ဖြတ်ထားပြီး ပယ်ချခံရရင်/သက်တမ်းကုန်ရင် အပြည့် ပြန်အမ်းပါတယ်။`, `Min ${settings.withdraw_min_coins.toLocaleString()} coins • daily max ${settings.withdraw_max_coins_per_day.toLocaleString()} coins • at least ${wdKeep.toLocaleString()} coins must stay in your account — max withdrawable ${wdMax.toLocaleString()} coins • coins are held on request and fully refunded on reject/expiry.`)}
            </p>
            {wdCoins > 0 && p.balance - wdCoins < wdKeep && (
              <p className="mt-1 text-[11px] font-semibold text-[#fb7185]">
                ⚠️ {L(lang, `ထုတ်ပြီးနောက် အကောင့်ထဲ အနည်းဆုံး ${wdKeep.toLocaleString()} coins ချန်ထားရပါမယ် — အများဆုံး ${wdMax.toLocaleString()} coins ပဲ ထုတ်လို့ရပါတယ်`, `You must keep at least ${wdKeep.toLocaleString()} coins in your account — you can withdraw at most ${wdMax.toLocaleString()} coins`)}
              </p>
            )}
            {wdPhone.trim() === "" && (
              <p className="mt-1 text-[11px] text-amber-300">{L(lang, "ငွေလက်ခံမယ့် ဖုန်းနံပါတ် ထည့်ပါ — Admin က အဲ့ဒီနံပါတ်ကို ငွေလွှဲပေးပါမယ်", "Enter the payout phone number — the admin will send the money to that number")}</p>
            )}
            {wdAcctTrim === "" && (
              <p className="mt-1 text-[11px] text-amber-300">{L(lang, "ငွေလက်ခံမယ့် အကောင့် နာမည် ထည့်ပါ — Admin က အဲ့ဒီနာမည်နဲ့ တိုက်စစ်ပြီး လွှဲပေးပါမယ်", "Enter the payout account name — the admin will verify and pay to that name")}</p>
            )}
            {!wdConfirm ? (
              <button type="button" className={`${btnPrimary} mt-2 w-full`} disabled={!wdValid || wdMut.isPending}
                onClick={() => setWdConfirm(true)}>
                {L(lang, "ငွေ ထုတ်မည်", "Withdraw")}
              </button>
            ) : (
              <div className="mt-2 rounded-xl border border-amber-400/40 bg-amber-400/10 p-2.5">
                <p className="font-bold">{L(lang, "အတည်ပြုပါ", "Confirm withdrawal")}</p>
                <p className="mt-0.5 text-[13px]">🪙 {wdCoins.toLocaleString()} → <b className="text-emerald-300">{wdNet.toLocaleString()} {L(lang, "ကျပ်", "Ks")}</b> • {wdMethod === "wave" ? "Wave Pay" : "KBZPay"} {wdPhone}</p>
                <p className="mt-0.5 text-[13px]">👤 {L(lang, "အကောင့် နာမည်", "Account name")}: <b>{wdAcctTrim}</b></p>
                <div className="mt-2 flex gap-2">
                  <button type="button" className={btnPrimary} disabled={wdMut.isPending} onClick={() => wdMut.mutate()}>
                    {L(lang, "ဟုတ်တယ် — ထုတ်မည်", "Yes, withdraw")}
                  </button>
                  <button type="button" className={btnGhost} onClick={() => setWdConfirm(false)}>
                    {L(lang, "မထုတ်တော့ပါ", "Cancel")}
                  </button>
                </div>
              </div>
            )}
            {wdMsg && <p className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2">{wdMsg}</p>}
          </>
        )}
      </div>

      <SectionTitle>{L(lang, "Platform Fee (Mode အလိုက်)", "Platform fee by mode")}</SectionTitle>
      <div className={cardCls}>
        {feeRows.map((f) => (
          <div key={f.arena} className="flex justify-between py-1">
            <span>{arenaLabel(lang, f.arena)}</span>
            <b className="text-amber-300">{f.type === "fixed" ? `${f.value} coins (fixed)` : `${f.value}%`}</b>
          </div>
        ))}
        <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Fee အသစ်က match အသစ်တွေအတွက်ပဲ သက်ရောက်ပါတယ်။ စပြီးသား match fee မပြောင်းပါ။", "New fees apply to new matches only; started matches keep their locked fee.")}</p>
      </div>

      <SectionTitle>{L(lang, "Coin ဝယ်ယူမှု တောင်းဆိုချက်များ", "Coin purchase requests")}</SectionTitle>
      <div className="grid gap-2">
        {(wallet.data?.purchase_requests.length ?? 0) === 0 && <p className="text-[var(--dim)]">{L(lang, "တောင်းဆိုချက် မရှိသေးပါ", "No requests yet")}</p>}
        {wallet.data?.purchase_requests.map((r) => (
          <div key={r.id} className={`${cardCls}`}>
            <div className="flex items-center gap-2">
              <p className="flex-1 font-bold">🪙 {r.coins.toLocaleString()} <span className="text-[11px] font-normal text-[var(--dim)]">{r.label}{r.txn_code ? ` • ${r.txn_code}` : ""} • {fmtDate(r.created_at)}</span></p>
              <StatusChip status={r.status} />
            </div>
            {r.sender_name && <p className="mt-1 text-[11px] text-[var(--dim)]">👤 {L(lang, "ငွေလွှဲသူ", "Sender")}: {r.sender_name}</p>}
            {r.proof_url && <img src={privBlobUrl(r.proof_url)} alt="Payment screenshot" className="mt-2 max-h-36 rounded-lg border border-[var(--border)]" />}
            {r.status === "rejected" && r.reject_reason && (
              <p className="mt-1 text-[12px] text-[#fb7185]">{L(lang, "ပယ်ချ အကြောင်းရင်း", "Reject reason")}: {r.reject_reason}</p>
            )}
            {r.status === "expired" && (
              <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "၂၄ နာရီအတွင်း admin မဆုံးဖြတ်လို့ သက်တမ်းကုန်သွားပါတယ်", "Expired — no admin decision within 24h")}</p>
            )}
          </div>
        ))}
        <p className="text-[11px] text-[var(--dim)]">{L(lang, "Pending ဆိုရင် Admin အတည်ပြုချက် စောင့်နေတာပါ။ Approved ဖြစ်မှ balance တိုးပါမယ်။", "Pending means it is waiting for admin approval. Your balance increases only when approved.")}</p>
      </div>

      <SectionTitle>{L(lang, "ငွေထုတ် တောင်းဆိုချက်များ", "My withdrawals")}</SectionTitle>
      <div className="grid gap-2">
        {(wallet.data?.withdraw_requests.length ?? 0) === 0 && <p className="text-[var(--dim)]">{L(lang, "ငွေထုတ် မှတ်တမ်း မရှိသေးပါ", "No withdrawals yet")}</p>}
        {wallet.data?.withdraw_requests.map((w) => (
          <div key={w.id} className={cardCls}>
            <div className="flex items-center gap-2">
              <p className="flex-1 font-bold">💸 {w.net_kyat.toLocaleString()} {L(lang, "ကျပ်", "Ks")}
                <span className="text-[11px] font-normal text-[var(--dim)]"> • 🪙 {w.coins.toLocaleString()} • {w.method === "wave" ? "Wave" : "KPay"} • {fmtDate(w.created_at)}</span>
              </p>
              <StatusChip status={w.status} />
            </div>
            {w.status === "rejected" && w.reason && (
              <p className="mt-1 text-[12px] text-[#fb7185]">{L(lang, "ပယ်ချ အကြောင်းရင်း", "Reject reason")}: {w.reason}</p>
            )}
            {(w.status === "rejected" || w.status === "expired") && (
              <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Coin အပြည့် ပြန်အမ်းပြီးပါပြီ", "Coins were fully refunded")}</p>
            )}
          </div>
        ))}
      </div>

      <SectionTitle>{L(lang, "Point မှတ်တမ်း", "Points history")}</SectionTitle>
      <div className="stagger grid gap-2">
        {(wallet.data?.points_transactions.length ?? 0) === 0 && <p className="text-[var(--dim)]">{L(lang, "မှတ်တမ်း မရှိသေးပါ", "No points yet")}</p>}
        {wallet.data?.points_transactions.map((t) => (
          <div key={t.id} className={`${cardCls} flex items-center gap-2`}>
            <div className="flex-1">
              <p className="font-bold">
                ⭐ {t.type} <span className={t.amount >= 0 ? "text-emerald-300" : "text-rose-300"}>{t.amount >= 0 ? "+" : ""}{t.amount}</span>
              </p>
              <p className="text-[11px] text-[var(--dim)]">{t.note}</p>
              <p className="text-[10px] text-[var(--dim)]">{t.code} • {fmtDate(t.created_at)}{t.balance_after != null ? ` • Bal ${t.balance_after}` : ""}</p>
            </div>
          </div>
        ))}
      </div>

      <SectionTitle>{L(lang, "ငွေလွှဲ မှတ်တမ်း", "Transaction history")}</SectionTitle>
      <div className="stagger grid gap-2">
        {wallet.data?.transactions.length === 0 && <p className="text-[var(--dim)]">{L(lang, "မှတ်တမ်း မရှိသေးပါ", "No transactions yet")}</p>}
        {wallet.data?.transactions.map((t) => (
          <div key={t.id} className={`${cardCls} flex items-center gap-2`}>
            <div className="flex-1">
              <p className="font-bold">
                {t.type} <span className={t.amount >= 0 ? "text-emerald-300" : "text-rose-300"}>{t.amount >= 0 ? "+" : ""}{t.amount}</span>
              </p>
              <p className="text-[11px] text-[var(--dim)]">{t.note}</p>
              <p className="text-[10px] text-[var(--dim)]">{t.code} • {fmtDate(t.created_at)}{t.balance_after != null ? ` • Bal ${t.balance_after}` : ""}</p>
            </div>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

/* ---------- Friend Chat (Batch 12 — standalone section, like the Diamond shop) ----------
 * 1:1 direct messages between friends only, persisted server-side in
 * dm_messages. Updates ride the normal poll cycle (same approach as the
 * match-room mini chat). The server scopes every read/write to the two
 * participants and rejects sends to non-friends. */

function DmThread({ lang, me, partner, settings, back }: {
  lang: Lang;
  me: Player;
  partner: Player;
  settings: Settings;
  back: () => void;
}) {
  const qc = useQueryClient();
  const { startDirect } = useDirect();
  const [draft, setDraft] = useState("");
  const [err, setErr] = useState("");
  const thread = useQuery({
    queryKey: ["dmThread", me.id, partner.id],
    queryFn: () => api.getDmThread({ player_id: me.id, partner_id: partner.id }),
    refetchInterval: 5000,
  });
  const messages = thread.data?.messages ?? [];
  const isFriend = thread.data?.is_friend ?? true;
  // Opening (or polling) the thread marks the partner's messages read.
  const lastMsgId = messages.length ? messages[messages.length - 1]!.id : 0;
  useEffect(() => {
    if (!lastMsgId) return;
    api.markDmRead({ player_id: me.id, partner_id: partner.id })
      .then(() => qc.invalidateQueries({ queryKey: ["dmConversations"] }))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastMsgId, me.id, partner.id]);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages.length]);
  const sendMut = useMutation({
    mutationFn: (text: string) => api.sendDm({ player_id: me.id, partner_id: partner.id, text }),
    onSuccess: (r) => {
      if (!r.ok) { setErr(r.error); toastError(r.error); }
      else {
        setErr("");
        qc.invalidateQueries({ queryKey: ["dmThread", me.id, partner.id] });
        qc.invalidateQueries({ queryKey: ["dmConversations"] });
      }
    },
  });
  const send = () => {
    const text = draft.trim();
    if (!text || sendMut.isPending) return;
    setDraft("");
    sendMut.mutate(text);
  };
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={pageArtSrc(settings, "chat_bg", wallCastleArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      <div className="mb-2 flex items-center gap-2">
        <button type="button" className={btnGhost} onClick={back} aria-label={L(lang, "နောက်သို့", "Back")}>
          <Icon d={I.back} className="h-4 w-4" />
        </button>
        <Avatar name={partner.name} color={partner.avatar_color} size={36} imageUrl={partner.avatar_url} />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 font-extrabold">
            <span className="truncate">{partner.name}</span>
            <PresenceDot online={partner.is_online} />
          </p>
          <p className="text-[11px] text-[var(--dim)]">
            {partner.is_online ? L(lang, "Online ရှိနေပါတယ်", "Online now") : L(lang, "Offline", "Offline")} • ID {partner.mlbb_id || "—"} ({partner.server_id || "—"})
          </p>
        </div>
      </div>
      {/* Batch 13 Add.2/Add.3: thread action row, shown only while the
          two are still friends — the shared Unfriend control (drives
          friendsAction remove; after unfriending the thread flips to
          the read-only "no longer friends" state below) and the
          directed 1v1 challenge entry. */}
      {thread.data?.ok && isFriend && (
        <div className="mb-2 flex flex-wrap gap-2">
          <button type="button" className={`${btnGhost} px-2.5 py-1.5 text-[12px]`}
            onClick={() => startDirect(partner.id, partner.name)}>
            ⚔️ {L(lang, "1v1 ချမယ်", "Challenge 1v1")}
          </button>
          <UnfriendButton lang={lang} meId={me.id} targetId={partner.id}
            onChanged={() => {
              qc.invalidateQueries({ queryKey: ["dmThread", me.id, partner.id] });
              qc.invalidateQueries({ queryKey: ["dmConversations"] });
              qc.invalidateQueries({ queryKey: ["friends"] });
            }} />
        </div>
      )}
      <div ref={scrollRef} className={`${cardCls} max-h-[55vh] min-h-[240px] overflow-y-auto`}>
        {thread.isPending ? (
          <p className="text-[var(--dim)]">Loading…</p>
        ) : thread.data && !thread.data.ok ? (
          <p className="text-rose-300">{thread.data.error}</p>
        ) : messages.length === 0 ? (
          <p className="py-6 text-center text-[var(--dim)]">{L(lang, "စာ မရှိသေးပါ — ပထမဆုံး စာ ပို့လိုက်ပါ 👋", "No messages yet — say hello 👋")}</p>
        ) : (
          <div className="grid gap-1.5">
            {messages.map((m) => (
              <div key={m.id} className={`flex ${m.mine ? "justify-end" : "justify-start"}`}>
                <div className={`max-w-[80%] rounded-2xl px-3 py-2 ${m.mine ? "rounded-br-md bg-[#2563eb]/35 text-blue-50" : "rounded-bl-md bg-[var(--surface-alt)]"}`}>
                  <p className="whitespace-pre-wrap break-words">{m.text}</p>
                  <p className={`mt-0.5 text-right text-[10px] ${m.mine ? "text-blue-200/70" : "text-[var(--dim)]"}`}>{fmtDate(m.created_at)}</p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {err && <p className="mt-2 rounded-lg bg-rose-500/15 p-2 text-rose-200">{err}</p>}
      {thread.data?.ok && !isFriend ? (
        <p className="mt-2 rounded-lg border border-amber-400/40 bg-amber-400/10 p-2.5 text-amber-200">
          🤝 {L(lang, "သူငယ်ချင်း မဟုတ်တော့ပါ — အရင် စာတွေ ကြည့်လို့ရပေမယ့် စာ အသစ် ပို့လို့ မရပါ။ ပြန် ပြောချင်ရင် Home မှာ ရှာပြီး Add Friend ပြန်လုပ်ပါ။", "You are no longer friends — you can still read the history, but new messages are blocked. Add them again from Home search to chat.")}
        </p>
      ) : (
        <div className="mt-2 flex gap-2">
          <input
            aria-label={L(lang, "Message ရေးရန်", "Type a message")}
            {...FIELDS.sendDm.text}
            className={inputCls}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") send(); }}
            placeholder={L(lang, "Message ရေးပါ…", "Type a message…")}
          />
          <button type="button" className={`${btnPrimary} glow-cyan shrink-0 px-3`} disabled={!draft.trim() || sendMut.isPending}
            onClick={send} aria-label={L(lang, "ပို့မည်", "Send")}>
            <Icon d={I.send} className="h-5 w-5" />
          </button>
        </div>
      )}
      </div>
    </div>
  );
}

function ChatView({ lang, me, settings, initialPartnerId, onPartnerOpened }: {
  lang: Lang;
  me: Player | null;
  settings: Settings;
  initialPartnerId: number | null;
  onPartnerOpened: () => void;
}) {
  const [openPartnerId, setOpenPartnerId] = useState<number | null>(initialPartnerId);
  // The friend-row deep link is ONE-SHOT: once it has opened the thread,
  // the App-level partner id is consumed, so leaving and re-entering via
  // the bottom-nav Chat entry lands on the conversation list.
  useEffect(() => {
    if (initialPartnerId) {
      setOpenPartnerId(initialPartnerId);
      onPartnerOpened();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPartnerId]);
  const conv = useQuery({
    queryKey: ["dmConversations", me?.id ?? 0],
    queryFn: () => api.listConversations({ player_id: me!.id }),
    enabled: !!me,
    refetchInterval: 8000,
  });
  if (!me) return <p className="text-[var(--dim)]">{L(lang, "Chat သုံးရန် အကောင့် အရင် ဖွင့်ပါ (Home)။", "Create an account first (Home).")}</p>;
  const conversations = conv.data?.conversations ?? [];
  const openConv = openPartnerId ? conversations.find((c) => c.partner.id === openPartnerId) : undefined;
  if (openPartnerId) {
    // The partner may not be in the list yet (opened from a friend row
    // before the first poll lands) — fall back to a minimal header using
    // the conversation row once it arrives; until then show loading.
    if (openConv) {
      return <DmThread lang={lang} me={me} partner={openConv.partner} settings={settings} back={() => setOpenPartnerId(null)} />;
    }
    if (conv.isPending) return <p className="py-10 text-center text-[var(--dim)]">Loading…</p>;
    // Not a friend and no history — nothing to open.
    return (
      <div className="relative">
        <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={pageArtSrc(settings, "chat_bg", wallCastleArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
        <div className="relative z-10">
        <button type="button" className={`${btnGhost} mb-2`} onClick={() => setOpenPartnerId(null)}>‹ {L(lang, "နောက်သို့", "Back")}</button>
        <p className="text-[var(--dim)]">{L(lang, "ဒီ player နဲ့ စကားပြောလို့ မရပါ — သူငယ်ချင်း မဟုတ်ပါ။", "Cannot chat with this player — you are not friends.")}</p>
        </div>
      </div>
    );
  }
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={pageArtSrc(settings, "chat_bg", wallCastleArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      <h2 className="text-[16px] font-extrabold">💬 {L(lang, "သူငယ်ချင်း Chat", "Friend chat")}</h2>
      <p className="mt-0.5 text-[12px] text-[var(--dim)]">{L(lang, "ကိုယ့် သူငယ်ချင်းတွေနဲ့ပဲ 1:1 စကားပြောလို့ရပါတယ်", "Private 1:1 chats with your friends")}</p>
      <div className="mt-3 grid gap-2">
        {conv.isPending && <p className="text-[var(--dim)]">Loading…</p>}
        {conversations.map((c) => (
          /* Batch 13 Add.2: the AVATAR opens the player-summary popup;
             the rest of the row keeps opening the DM thread. */
          <div key={c.partner.id} className={`${cardCls} flex w-full items-center gap-2.5`}>
            <span className="relative shrink-0">
              <PlayerAvatar id={c.partner.id} name={c.partner.name} color={c.partner.avatar_color} size={44} imageUrl={c.partner.avatar_url} meId={me.id} />
              <span className="pointer-events-none absolute -bottom-0.5 -right-0.5 rounded-full border-2 border-[var(--surface)]">
                <PresenceDot online={c.partner.is_online} size={10} />
              </span>
            </span>
            <button type="button" onClick={() => setOpenPartnerId(c.partner.id)}
              aria-label={`${c.partner.name} — ${L(lang, "Chat ဖွင့်ရန်", "Open chat")}`}
              className="neon-btn min-w-0 flex-1 text-left">
              <span className="flex items-baseline gap-2">
                <span className="truncate font-bold">{c.partner.name}</span>
                {c.last_at && <span className="ml-auto shrink-0 text-[10px] text-[var(--dim)]">{fmtAgo(c.last_at, lang)}</span>}
              </span>
              <span className="block truncate text-[12px] text-[var(--dim)]">
                {c.last_text
                  ? `${c.last_mine ? `${L(lang, "သင်", "You")}: ` : ""}${c.last_text}`
                  : c.is_friend
                    ? L(lang, "စကား စပြောရန် နှိပ်ပါ", "Tap to start chatting")
                    : L(lang, "သူငယ်ချင်း မဟုတ်တော့ပါ", "No longer friends")}
              </span>
            </button>
            {c.unread > 0 && (
              <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[#fb4d6d] px-1 text-[10px] font-bold text-white">{c.unread}</span>
            )}
          </div>
        ))}
        {!conv.isPending && conversations.length === 0 && (
          <p className="text-[var(--dim)]">{L(lang, "သူငယ်ချင်း မရှိသေးပါ — Home မှာ နာမည် / MLBB ID နဲ့ ရှာပြီး Add Friend လုပ်ပြီးမှ Chat ပြောလို့ရပါမယ်။", "No friends yet — search by name / MLBB ID on Home and Add Friend first.")}</p>
        )}
      </div>
      </div>
    </div>
  );
}

/* ---------- Diamond shop (standalone section — NOT part of the Wallet) ---------- */

function DiamondView({ lang, me, settings, diamondPackages, diamondOrders, go }: {
  lang: Lang;
  me: Player | null;
  settings: Settings;
  diamondPackages: DiamondPackage[];
  diamondOrders: DiamondOrder[];
  go: (t: string) => void;
}) {
  const qc = useQueryClient();
  const [diaMsg, setDiaMsg] = useState("");
  const buyDiaMut = useMutation({
    mutationFn: (args: { packageId: number; payment: "coins" | "points" }) =>
      api.buyDiamonds({ player_id: me!.id, package_id: args.packageId, payment: args.payment }),
    onSuccess: (r) => {
      setDiaMsg(r.ok
        ? L(lang, `မှာပြီးပါပြီ (Order #${r.order_id}) — Admin က diamond ကို သင့် MLBB account ထဲ ပို့ပေးပါမယ်။`, `Ordered (Order #${r.order_id}) — the admin will deliver the diamonds to your MLBB account.`)
        : r.error);
      if (!r.ok) toastError(r.error);
      qc.invalidateQueries();
    },
  });
  // Batch 44: never auto-reload over an in-flight diamond order.
  useUpdateBlocker("diamond-submitting", buyDiaMut.isPending);
  if (!me) return <p className="text-[var(--dim)]">{L(lang, "Diamond ဆိုင် သုံးရန် အကောင့် အရင် ဖွင့်ပါ (Home)။", "Create an account first (Home).")}</p>;
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={pageArtSrc(settings, "diamond_bg", wallCrystalArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      {/* Batch 23: crystal-cave banner above the shop title. */}
      <div className="relative h-32 overflow-hidden rounded-2xl border-2 border-[#caa12f88] shadow-[0_0_0_1px_rgba(243,210,122,0.2),0_0_24px_rgba(233,199,103,0.18),0_14px_30px_rgba(2,6,23,0.5)]">
        <img src={pageArtSrc(settings, "diamond_banner", bannerDiamondArt)} alt="" aria-hidden draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#070b1e]/90 via-transparent to-transparent" />
        <h2 className="absolute bottom-0 left-0 p-3 text-[16px] font-extrabold text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.9)]">💎 {L(lang, "Diamond ဆိုင်", "Diamond shop")}</h2>
      </div>
      <div className="mt-3 rounded-2xl border border-sky-400/40 bg-gradient-to-br from-sky-500/15 to-[var(--surface)] p-4">
        <p className="text-[var(--dim)]">{L(lang, "Coin နဲ့ MLBB diamond ဝယ်ရန် သုံးနိုင်သော Coin", "Your coin balance for diamond purchases")}</p>
        <div className="mt-1 flex items-end justify-between gap-2">
          <p className="text-[26px] font-black text-amber-300">🪙 {me.balance.toLocaleString()}</p>
          <button type="button" className={btnGhost} onClick={() => go("wallet")}>
            {L(lang, "Wallet မှာ Coin ဖြည့်မည်", "Top up in Wallet")} ›
          </button>
        </div>
        <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "မှာတာနဲ့ coin ဖြတ်ပြီး Admin က diamond ကို သင့် MLBB ID ထဲ ကိုယ်တိုင် ပို့ပေးပါမယ်။ ပယ်ချခံရ/သက်တမ်းကုန်ရင် coin အပြည့် ပြန်အမ်းပါတယ်။", "Coins are deducted when you order; the admin delivers the diamonds to your MLBB ID manually. Rejected/expired orders refund in full.")}</p>
        <p className="mt-1 text-[13px] font-bold text-sky-200">⭐ {L(lang, "Cashback Point", "Cashback Points")}: {me.points.toLocaleString()} <span className="text-[11px] font-normal text-[var(--dim)]">(1 Point = 1 coin — {L(lang, "Package ဈေးအပြည့် Point နဲ့ ပေးနိုင်ပါတယ်", "a package can be paid in full with Points")})</span></p>
      </div>
      {diaMsg && <p className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2">{diaMsg}</p>}

      <SectionTitle>💎 {L(lang, "Diamond Packages", "Diamond packages")}</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        {diamondPackages.length === 0 && (
          <p className="text-[var(--dim)]">{L(lang, "Diamond package မရှိသေးပါ — Admin ထည့်ပြီးမှ ဝယ်လို့ရပါမယ်။", "No diamond packages yet — the admin has not added any.")}</p>
        )}
        {diamondPackages.map((pk) => {
          const afford = me.balance >= pk.price_coins;
          const affordPoints = me.points >= pk.price_coins;
          return (
            <div key={pk.id} className="rounded-2xl border border-sky-400/40 bg-gradient-to-br from-sky-500/10 to-[var(--surface)] p-3">
              <p className="text-[20px] font-black text-sky-300">💎 {pk.diamonds.toLocaleString()}</p>
              <p className="font-bold">{pk.name}</p>
              {pk.bonus_text && <p className="mt-0.5 inline-block rounded-full bg-fuchsia-500/20 px-2 py-0.5 text-[10px] font-bold text-fuchsia-200">{pk.bonus_text}</p>}
              <p className="mt-1 text-[13px] text-amber-300">🪙 {pk.price_coins.toLocaleString()} coins</p>
              <button type="button" className={`${btnPrimary} mt-2 w-full`} disabled={!afford || buyDiaMut.isPending}
                onClick={() => buyDiaMut.mutate({ packageId: pk.id, payment: "coins" })}>
                {L(lang, "🪙 Coin နဲ့ ဝယ်မယ်", "Buy with coins")}
              </button>
              {!afford && (
                <p className="mt-1 text-center text-[11px] text-[#fb7185]">{L(lang, "Coin မလုံလောက်ပါ — အရင် top up လုပ်ပါ", "Not enough coins — top up first")}</p>
              )}
              <button type="button" className={`${btnGhost} mt-1.5 w-full`} disabled={!affordPoints || buyDiaMut.isPending}
                onClick={() => buyDiaMut.mutate({ packageId: pk.id, payment: "points" })}>
                {L(lang, "⭐ Point နဲ့ ဝယ်မယ်", "Buy with Points")}
              </button>
              {!affordPoints && (
                <p className="mt-1 text-center text-[11px] text-[var(--dim)]">{L(lang, "Point မလုံလောက်ပါ", "Not enough Points")}</p>
              )}
            </div>
          );
        })}
      </div>

      <SectionTitle>{L(lang, "ကျွန်တော့် Diamond orders", "My diamond orders")}</SectionTitle>
      <div className="grid gap-2">
        {diamondOrders.length === 0 && <p className="text-[var(--dim)]">{L(lang, "Diamond order မရှိသေးပါ", "No diamond orders yet")}</p>}
        {diamondOrders.map((o) => (
          <div key={o.id} className={cardCls}>
            <div className="flex items-center gap-2">
              <p className="flex-1 font-bold">💎 {o.diamonds.toLocaleString()} <span className="text-[11px] font-normal text-[var(--dim)]">{o.package_name} • {o.payment_type === "points" ? `⭐ ${o.price_coins.toLocaleString()} Point` : `🪙 ${o.price_coins.toLocaleString()}`} • {o.txn_code} • {fmtDate(o.created_at)}</span></p>
              <StatusChip status={o.status} />
            </div>
            {o.status === "pending" && (
              <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "Admin diamond ပို့ပေးဖို့ စောင့်နေပါတယ်…", "Waiting for the admin to deliver the diamonds…")}</p>
            )}
            {o.status === "fulfilled" && (
              <p className="mt-1 text-[12px] text-emerald-300">{L(lang, "Diamond ပို့ပြီးပါပြီ — MLBB account ထဲ စစ်ကြည့်ပါ။", "Diamonds delivered — check your MLBB account.")}</p>
            )}
            {o.status === "rejected" && (
              <p className="mt-1 text-[12px] text-[#fb7185]">
                {o.payment_type === "points"
                  ? L(lang, "ပယ်ချခံရပြီး Point အပြည့် ပြန်အမ်းပြီးပါပြီ", "Rejected — Points fully refunded")
                  : L(lang, "ပယ်ချခံရပြီး coin အပြည့် ပြန်အမ်းပြီးပါပြီ", "Rejected — coins fully refunded")}
                {o.reject_reason ? ` • ${L(lang, "အကြောင်းရင်း", "Reason")}: ${o.reject_reason}` : ""}
              </p>
            )}
            {o.status === "expired" && (
              <p className="mt-1 text-[12px] text-[var(--dim)]">{o.payment_type === "points"
                ? L(lang, "၂၄ နာရီအတွင်း admin မဆုံးဖြတ်လို့ သက်တမ်းကုန်ပြီး Point အပြည့် ပြန်အမ်းပြီးပါပြီ", "Expired after 24h without an admin decision — Points fully refunded")
                : L(lang, "၂၄ နာရီအတွင်း admin မဆုံးဖြတ်လို့ သက်တမ်းကုန်ပြီး coin အပြည့် ပြန်အမ်းပြီးပါပြီ", "Expired after 24h without an admin decision — coins fully refunded")}</p>
            )}
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

/* ---------- Tournaments ---------- */

function TournamentView({ lang, me, settings }: { lang: Lang; me: Player | null; settings: Settings }) {
  const qc = useQueryClient();
  const now = useNow(1000);
  const [names, setNames] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState("");
  const q = useQuery({ queryKey: ["tournaments"], queryFn: () => api.listTournaments({}), refetchInterval: 8000 });
  // Feature batch (item 7b): per-tournament payment choice when the
  // tournament has an entry fee (coin or Point — never mixed).
  const [payChoice, setPayChoice] = useState<Record<number, "coins" | "points">>({});
  const regMut = useMutation({
    mutationFn: (args: { tid: number; payment: "coins" | "points" }) =>
      api.registerTournament({ tournament_id: args.tid, player_id: me?.id ?? null, entrant_name: (names[args.tid] || me?.name || "").trim(), payment: args.payment }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "စာရင်းသွင်းပြီးပါပြီ ✓", "Registered ✓") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries({ queryKey: ["tournaments"] }); qc.invalidateQueries(); },
  });
  // Batch 44: never auto-reload over an in-flight tournament entry.
  useUpdateBlocker("tournament-submitting", regMut.isPending);
  return (
    <div className="relative">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0"><img src={pageArtSrc(settings, "tournament_bg", wallTrophyArt)} alt="" draggable={false} className="h-full w-full object-cover object-center" /></div>
      <div className="relative z-10">
      {/* Batch 23: golden-trophy banner above the tournaments title
          (HEROES[2] — the same baked default the tournament cards use). */}
      <div className="relative h-32 overflow-hidden rounded-2xl border-2 border-[#caa12f88] shadow-[0_0_0_1px_rgba(243,210,122,0.2),0_0_24px_rgba(233,199,103,0.18),0_14px_30px_rgba(2,6,23,0.5)]">
        <img src={HEROES[2]} alt="" aria-hidden draggable={false} className="absolute inset-0 h-full w-full object-cover" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-[#070b1e]/90 via-transparent to-transparent" />
        <h2 className="absolute bottom-0 left-0 p-3 text-[16px] font-extrabold text-white [text-shadow:0_1px_8px_rgba(0,0,0,0.9)]">🏆 {L(lang, "ပြိုင်ပွဲကြီးများ", "Tournaments")}</h2>
      </div>
      {msg && <p className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2">{msg}</p>}
      <div className="mt-3 grid gap-3">
        {q.data?.tournaments.length === 0 && <p className="text-[var(--dim)]">{L(lang, "ပြိုင်ပွဲ မရှိသေးပါ။ Admin က ဖန်တီးရင် ဒီမှာ ပေါ်လာပါမယ်။", "No tournaments yet. Admin-created tournaments appear here.")}</p>}
        {q.data?.tournaments.map((t) => (
          <div key={t.id} className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
            <div className="relative">
              <img src={HEROES[t.banner_idx % HEROES.length]} alt={t.name} className="h-28 w-full object-cover" />
              <div className="absolute inset-0 bg-gradient-to-t from-[#070b1e]/95 to-transparent" />
              <div className="absolute bottom-0 p-3">
                <p className="text-[16px] font-extrabold">{t.name}</p>
                <p className="text-[12px] text-amber-300">🏆 {t.prize.toLocaleString()} coins • {t.entry_type === "solo" ? "Solo" : "Team"} • {t.team_size}v{t.team_size}</p>
                {t.entry_fee_coins > 0
                  ? <p className="text-[12px] font-bold text-sky-200">🎟️ {L(lang, "ဝင်ကြေး", "Entry fee")}: 🪙 {t.entry_fee_coins.toLocaleString()} coin / ⭐ Point</p>
                  : <p className="text-[12px] text-emerald-300">🎟️ {L(lang, "ဝင်ကြေး အခမဲ့", "Free entry")}</p>}
              </div>
              <span className="absolute right-2 top-2"><StatusChip status={t.status} /></span>
            </div>
            <div className="p-3">
              <p className="text-[12px] text-[var(--dim)]">
                {L(lang, "စတင်ရန်", "Starts in")}: <b className="text-[#f3d27a]">{fmtClock(new Date(t.starts_at).getTime() - now)}</b> • {fmtDate(t.starts_at)}
              </p>
              {t.rules && <p className="mt-1 text-[12px]">📜 {t.rules}</p>}
              {t.champion && <p className="mt-1 font-bold text-amber-300">👑 Champion: {t.champion}</p>}
              <p className="mt-2 font-bold">{L(lang, "စာရင်းသွင်းထားသူများ", "Entries")} ({t.entries.length})</p>
              <div className="mt-1 flex flex-wrap gap-1.5">
                {t.entries.map((e) => <span key={e.id} className="flex items-center gap-1.5 rounded-full bg-[var(--surface-alt)] py-0.5 pl-0.5 pr-2 text-[11px]">{e.image_url ? <img src={e.image_url} alt={`${e.entrant_name} logo`} className="h-5 w-5 rounded-full object-cover" /> : null}{e.entrant_name}</span>)}
                {t.entries.length === 0 && <span className="text-[var(--dim)]">—</span>}
              </div>
              {t.status !== "completed" && (
                <div className="mt-2">
                  <div className="flex gap-2">
                    <input aria-label="Entrant name" {...FIELDS.registerTournament.entrant_name} className={inputCls} placeholder={me?.name ?? L(lang, "အမည် / Team အမည်", "Name / team name")}
                      value={names[t.id] ?? ""} onChange={(e) => setNames({ ...names, [t.id]: e.target.value })} />
                    <button type="button" className={btnPrimary} disabled={regMut.isPending || (t.entry_fee_coins > 0 && !!me && ((payChoice[t.id] ?? "coins") === "coins" ? me.balance < t.entry_fee_coins : me.points < t.entry_fee_coins))}
                      onClick={() => regMut.mutate({ tid: t.id, payment: payChoice[t.id] ?? "coins" })}>
                      {L(lang, "စာရင်းသွင်း", "Register")}
                    </button>
                  </div>
                  {t.entry_fee_coins > 0 && me && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px]">
                      <span className="text-[var(--dim)]">{L(lang, "ဝင်ကြေး ပေးရန်:", "Pay entry with:")}</span>
                      <button type="button" className={(payChoice[t.id] ?? "coins") === "coins" ? btnPrimary : btnGhost} disabled={me.balance < t.entry_fee_coins}
                        onClick={() => setPayChoice((s) => ({ ...s, [t.id]: "coins" }))}>
                        🪙 Coin ({me.balance.toLocaleString()})
                      </button>
                      <button type="button" className={(payChoice[t.id] ?? "coins") === "points" ? btnPrimary : btnGhost} disabled={me.points < t.entry_fee_coins}
                        onClick={() => setPayChoice((s) => ({ ...s, [t.id]: "points" }))}>
                        ⭐ Point ({me.points.toLocaleString()})
                      </button>
                    </div>
                  )}
                </div>
              )}
              {t.bracket.length > 0 && (
                <div className="mt-3">
                  <p className="font-bold">🗂️ Bracket (Live)</p>
                  {[...new Set(t.bracket.map((b) => b.round))].sort().map((round) => (
                    <div key={round} className="mt-1.5">
                      <p className="text-[11px] text-[var(--dim)]">Round {round}</p>
                      <div className="grid gap-1.5">
                        {t.bracket.filter((b) => b.round === round).map((b) => (
                          <div key={b.id} className="flex items-center gap-2 rounded-lg bg-[var(--surface-alt)] px-2 py-1.5">
                            <span className={`flex items-center gap-1.5 ${b.winner === b.label_a ? "font-bold text-amber-300" : ""}`}>{b.image_a_url ? <img src={b.image_a_url} alt={`${b.label_a} logo`} className="h-6 w-6 rounded-full object-cover" /> : null}{b.label_a}</span>
                            <span className="text-fuchsia-400">VS</span>
                            <span className={`flex items-center gap-1.5 ${b.winner === b.label_b ? "font-bold text-amber-300" : ""}`}>{b.image_b_url ? <img src={b.image_b_url} alt={`${b.label_b} logo`} className="h-6 w-6 rounded-full object-cover" /> : null}{b.label_b}</span>
                            {b.winner && <span className="ml-auto flex items-center gap-1 text-[11px] text-emerald-300">{b.winner_image_url ? <img src={b.winner_image_url} alt={`${b.winner} logo`} className="h-5 w-5 rounded-full object-cover" /> : null}👑 {b.winner}</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      </div>
    </div>
  );
}

/* ---------- More sections ---------- */

/** Batch 14 (C1): the Profile Google row. Already linked → a status
 *  line. Not linked → a GIS button (initialized exactly like the
 *  RegisterForm one) that calls googleLogin in LINK MODE with the
 *  player's own session, so the verified Google identity attaches to
 *  THIS account; the profile then refreshes from the server. */
function GoogleLinkRow({ lang, settings, me }: { lang: Lang; settings?: Settings; me: Player }) {
  const qc = useQueryClient();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const gBtnRef = useRef<HTMLDivElement | null>(null);
  const googleReady = !!(settings?.google_effective_enabled && settings?.google_effective_client_id);
  // Batch 52: GIS loading (race fix, error + 8s fallback, retry) is
  // shared via useGisButton; the render params below are unchanged.
  const { gisFailed, retryGis } = useGisButton({
    enabled: !me.has_google && googleReady,
    clientId: settings?.google_effective_client_id,
    containers: () => [gBtnRef.current],
    render: (g) => {
      if (!gBtnRef.current) return;
      g.accounts.id.initialize({
        client_id: settings?.google_effective_client_id ?? "",
        callback: async (resp) => {
          if (!resp.credential) return;
          setErr("");
          setBusy(true);
          try {
            const sess = currentSession();
            const r = await api.googleLogin({ id_token: resp.credential, player_id: me.id, session_token: sess.token });
            if (r.ok) qc.invalidateQueries();
            else setErr(r.error || "Google ချိတ်လို့ မရပါ");
          } catch {
            setErr("Google server error — ပြန်ကြိုးစားပါ");
          }
          setBusy(false);
        },
      });
      g.accounts.id.renderButton(gBtnRef.current, { theme: "filled_blue", size: "large", text: "continue_with", width: "300" });
    },
    deps: [me.has_google, me.id],
  });
  return (
    <div className={`${cardCls} mt-3`}>
      <p className="font-bold">🔐 Google {L(lang, "အကောင့်", "account")}</p>
      {me.has_google ? (
        <p className="mt-1 text-[12px] font-semibold text-emerald-300">
          ✓ {L(lang, "Google အကောင့် ချိတ်ထားပါတယ် (sign-in အတွက် သုံးနိုင်ပါတယ်)", "A Google account is linked (you can use it to sign in)")}
        </p>
      ) : googleReady ? (
        <div className="mt-2">
          {/* Batch 43: once the warning clock is running, this row is
              where the warned player links — name the deadline and the
              consequence right at the button. */}
          {me.gmail_warn_at && (
            <p className="mb-2 text-[12px] font-semibold leading-relaxed text-amber-300">
              {L(lang,
                `⏰ Gmail ချိတ်ဖို့ သတိပေးချက် ရထားပါတယ် — ${gmailDeadlineLabel(me.gmail_warn_at)} နောက်ဆုံးထားပြီး ချိတ်ပါ။ မချိတ်ရင် အဲဒီနောက်ပိုင်း ချိတ်ပြီးသည်အထိ app ဝင်သုံးလို့ ရမှာ မဟုတ်ပါဘူး (အကောင့် မဖျက်ပါ, ဘာမှ မပျက်ပါ)။`,
                `⏰ You have a Gmail-link warning — please link by ${gmailDeadlineLabel(me.gmail_warn_at)}. After that, app access pauses until you link (your account is never deleted and nothing is lost).`)}
            </p>
          )}
          <p className="mb-2 text-[12px] text-[var(--dim)]">{L(lang, "Google အကောင့် ချိတ်ဆက်မယ် — နောက်တစ်ခါ Google နဲ့ တန်းဝင်နိုင်ပါမယ်။", "Link a Google account — next time you can sign in with Google directly.")}</p>
          <div ref={gBtnRef} className="flex justify-center" aria-label="Google အကောင့် ချိတ်ဆက်မယ်" />
          {gisFailed && <GisFallback lang={lang} onRetry={retryGis} context="link" />}
          {/* Batch 53: scriptless redirect login — always visible, so linking never waits ~8s for the GSI fallback. */}
          <GoogleRedirectLink lang={lang} context="link" playerId={me.id} />
          {busy && <p className="mt-1 text-center text-[var(--dim)]">{L(lang, "ချိတ်နေပါတယ်…", "Linking…")}</p>}
          {err && <p className="mt-1 text-center text-[#fb7185]">{err}</p>}
        </div>
      ) : (
        <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "Google login မချိတ်ရသေးပါ — Admin က setup လုပ်ပြီးမှ ချိတ်နိုင်ပါမယ်။", "Google sign-in is not set up yet — linking becomes available once the admin finishes setup.")}</p>
      )}
    </div>
  );
}

function ProfileSection({ lang, me, settings, switchPlayer, onRegistered, openChat }: {
  lang: Lang;
  me: Player | null;
  players: Player[];
  settings?: Settings;
  switchPlayer: (id: number) => void;
  onRegistered: (p: Player) => void;
  openChat: (partnerId: number) => void;
}) {
  const qc = useQueryClient();
  const { startDirect } = useDirect();
  // Feature batch (items 7+8): the wallet payload carries the Points
  // balance, VIP tier and strike count for the profile cards below
  // (same query key as WalletView — one shared cache).
  const walletQ = useQuery({
    queryKey: ["wallet", me?.id],
    queryFn: () => api.getWallet({ player_id: me!.id }),
    enabled: !!me,
  });
  const [name, setName] = useState(me?.name ?? "");
  const [mlbbId, setMlbbId] = useState(me?.mlbb_id ?? "");
  const [serverId, setServerId] = useState(me?.server_id ?? "");
  const [gameName, setGameName] = useState(me?.game_name ?? "");
  // Batch 14 (C3): the game-name lock starts from the server's flag.
  const [nameLocked, setNameLocked] = useState(me?.game_name_locked ?? false);
  const [color, setColor] = useState(me?.avatar_color ?? AVATAR_COLORS[0]!);
  const [msg, setMsg] = useState("");
  useEffect(() => {
    if (me) { setName(me.name); setMlbbId(me.mlbb_id); setServerId(me.server_id); setGameName(me.game_name); setNameLocked(me.game_name_locked); setColor(me.avatar_color); }
  }, [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const saveMut = useMutation({
    mutationFn: () => api.updateProfile({ player_id: me!.id, name, mlbb_id: mlbbId, server_id: serverId, game_name: gameName, rank: me?.rank ?? "Bronze", avatar_color: color }),
    onSuccess: (r) => {
      if (r.ok) { setMsg(L(lang, "သိမ်းပြီးပါပြီ ✓", "Saved ✓")); qc.invalidateQueries(); }
      else {
        const err = r.error || L(lang, "သိမ်းလို့ မရပါ — နာမည် ထပ်နေတာ (သို့) session သက်တမ်းကုန်တာ ဖြစ်နိုင်ပါတယ်", "Could not save — the name may already be taken, or your session expired");
        setMsg(err);
        toastError(err);
      }
    },
  });
  const [avatarMsg, setAvatarMsg] = useState("");
  const [avatarPreview, setAvatarPreview] = useState("");
  const avatarUploadMut = useMutation({
    mutationFn: (args: { b64: string; mime: string }) => api.uploadAvatar({ player_id: me!.id, image_base64: args.b64, image_mime: args.mime }),
    onSuccess: (r) => { setAvatarMsg(r.ok ? L(lang, "Profile ပုံ တင်ပြီးပါပြီ ✓", "Profile picture uploaded ✓") : r.error); if (!r.ok) toastError(r.error); if (r.ok) { setAvatarPreview(""); qc.invalidateQueries(); } },
    onError: () => setAvatarMsg(L(lang, "ပုံ တင်လို့ မရပါ — ပြန်ကြိုးစားပါ", "Upload failed — try again")),
  });
  const avatarDeleteMut = useMutation({
    mutationFn: () => api.deleteAvatar({ player_id: me!.id }),
    onSuccess: (r) => { setAvatarMsg(r.ok ? L(lang, "Profile ပုံ ဖျက်ပြီးပါပြီ — အရောင် disc ပြန်သုံးပါမယ်", "Picture removed — color disc restored") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  // M4 (2026-12-08): real server-side sign-out — Logout deletes THIS
  // device's session; "Log out everywhere" deletes ALL of the player's
  // sessions. Either way the parent then clears the local session and
  // returns to the login screen (switchPlayer(0)).
  const logoutMut = useMutation({
    mutationFn: async () => await api.logout({ player_id: me!.id }),
    onSettled: () => switchPlayer(0),
  });
  const logoutAllMut = useMutation({
    mutationFn: async () => await api.logoutAll({ player_id: me!.id }),
    onSettled: () => switchPlayer(0),
  });
  const friends = useQuery({
    queryKey: ["friends", me?.id],
    queryFn: () => api.friendsAction({ action: "list", player_id: me!.id, friend_id: 0 }),
    enabled: !!me,
  });
  const savedRules = useQuery({
    queryKey: ["savedRules", me?.id],
    queryFn: () => api.listSavedRules({ player_id: me!.id }),
    enabled: !!me,
  });
  const delRuleMut = useMutation({
    mutationFn: (id: number) => api.deleteSavedRule({ player_id: me!.id, rule_id: id }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["savedRules", me?.id] }),
  });
  const achievements: string[] = [];
  if (me) {
    if (me.wins >= 1) achievements.push("🏅 ပထမဆုံး အနိုင်");
    if (me.wins >= 10) achievements.push("🔥 ၁၀ ပွဲ အနိုင်ရှင်");
    if (me.best_streak >= 3) achievements.push(`⚡ Win streak ${me.best_streak}`);
    if (me.reputation >= 100) achievements.push("🛡️ ယုံကြည်စိတ်ချရသူ");
    if (me.badges) achievements.push(...me.badges.split(",").filter(Boolean));
  }
  return (
    <div>
      <SectionTitle>{L(lang, "အကောင့်", "Account")}</SectionTitle>
      {/* Batch 33: own flagged status — the MLBB ID was not found, fix it
          in the Profile form below within the 2-day grace period. */}
      {me && me.mlbb_flagged && (
        <div className="mb-2 rounded-2xl border border-rose-400/60 bg-rose-500/15 p-2.5">
          <p className="text-[13px] font-bold text-rose-200">⚠️ {L(lang, "MLBB ID မတွေ့ပါ — 2 ရက်အတွင်း အောက်က Profile မှာ မှန်တဲ့ MLBB ID + Server ID ပြင်ပါ, မပြင်ရင် အကောင့် ဖျက်ခံရပါမယ်", "MLBB ID not found — fix it with the correct MLBB ID + Server ID in Profile below within 2 days, or the account will be deleted")}</p>
        </div>
      )}
      {/* ONLY the signed-in player's own account lives here — no list of
          other accounts, no account switcher (Owner privacy rule). */}
      {me ? (
        <>
          <p className="text-[11px] text-[var(--dim)]">
            {L(lang, "ဒီနေရာမှာ ကိုယ့် အကောင့်ရဲ့ အချက်အလက်ပဲ ပြပါတယ်။ အကောင့်ပြောင်းချင်ရင် အရင် Logout လုပ်ပြီး ကိုယ့်အကောင့်နဲ့ ပြန်ဝင်ပါ။", "Only your own account is shown here. To use a different account, log out and sign in with it.")}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-[#e9c767] px-2.5 py-1.5 font-bold text-[#03222e]">👤 {me.name} ({me.role})</span>
            <button type="button" className={btnDanger} disabled={logoutMut.isPending || logoutAllMut.isPending} onClick={() => logoutMut.mutate()}>
              {L(lang, "Logout — အကောင့်မှ ထွက်ရန်", "Log out")}
            </button>
            <button type="button" className={btnGhost} disabled={logoutMut.isPending || logoutAllMut.isPending} onClick={() => logoutAllMut.mutate()}>
              🚪 {L(lang, "အကုန် log out — device အားလုံးမှ ထွက်ရန်", "Log out everywhere (all devices)")}
            </button>
          </div>
        </>
      ) : (
        <div className="mt-2"><RegisterForm lang={lang} settings={settings} onDone={onRegistered} /></div>
      )}

      {me && (
        <>
          <SectionTitle>{L(lang, "ကျွန်ုပ်၏ Profile", "My profile")}</SectionTitle>
          <div className={cardCls}>
            <div className="flex items-center gap-3">
              <Avatar name={me.name} color={me.avatar_color} size={56} imageUrl={me.avatar_url} />
              <div>
                <p className="text-[16px] font-extrabold">{me.name}</p>
                {me.game_name && <p className="text-[12px] font-semibold text-[#f3d27a]">🎮 {me.game_name}</p>}
                <p className="text-[12px] text-[var(--dim)]"><span className="font-bold" style={{ color: RANK_COLORS[me.rank] ?? "#fbbf24" }}>{me.rank}</span> • Role: {me.role} • <StatusChip status={me.status} /></p>
                <p className="text-[12px]">🪙 {me.balance} <span className="text-[var(--dim)]">(🔒 {me.locked_coins})</span>{me.held_coins > 0 && <span className="text-amber-300"> (⏸️ {me.held_coins})</span>}</p>
                <p className="text-[12px]">⭐ {L(lang, "Point", "Points")}: <b className="text-sky-200">{me.points.toLocaleString()}</b></p>
              </div>
            </div>
            {walletQ.data && (() => {
              const vip = walletQ.data.vip;
              const vipPct = vip.next_at === null ? 100 : Math.min(100, Math.round((vip.matches_7d / Math.max(1, vip.next_at)) * 100));
              return (
                <div className="mt-3 rounded-xl border border-[#caa12f66] bg-[var(--surface-alt)] p-2.5">
                  <p className="text-[13px] font-extrabold text-[#f3d27a]">{vipTierLabel(lang, vip.tier)} <span className="text-[11px] font-normal text-[var(--dim)]">— Fee {vip.rate}%</span></p>
                  <p className="mt-0.5 text-[12px] text-[var(--dim)]">
                    {L(lang, `လွန်ခဲ့တဲ့ ၇ ရက်အတွင်း ပြီးခဲ့တဲ့ ပွဲ: ${vip.matches_7d} ပွဲ`, `Completed matches in the last 7 days: ${vip.matches_7d}`)}
                    {vip.next_at !== null
                      ? L(lang, ` • နောက် VIP အဆင့်အတွက် ${Math.max(0, vip.next_at - vip.matches_7d)} ပွဲ လို`, ` • ${Math.max(0, vip.next_at - vip.matches_7d)} more matches to the next VIP tier`)
                      : L(lang, " • အမြင့်ဆုံး VIP အဆင့် ရောက်နေပါပြီ", " • you are at the top VIP tier")}
                  </p>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface)]">
                    <div className="h-full rounded-full bg-[#e9c767]" style={{ width: `${vipPct}%` }} />
                  </div>
                  {walletQ.data.strikes > 0 && (
                    <p className="mt-1.5 text-[12px] font-bold text-orange-300">⚠️ {L(lang, "ပစ်ဒဏ်", "Strikes")}: {walletQ.data.strikes}/3 — {L(lang, "၃ ခု ပြည့်ရင် အကောင့် ပိတ်ပြီး လက်ကျန် coin သိမ်းပါတယ်", "at 3 the account is banned and its coin balance is forfeited")}</p>
                  )}
                </div>
              );
            })()}
            {(() => {
              const nt = nextTier(me.wins);
              const curColor = RANK_COLORS[me.rank] ?? "#fbbf24";
              if (!nt) {
                return (
                  <p className="mt-2 text-[12px] font-bold" style={{ color: curColor }}>
                    👑 {L(lang, `${me.rank} — အမြင့်ဆုံး rank ရောက်နေပါပြီ`, `${me.rank} — you are at the top rank`)}
                  </p>
                );
              }
              const pct = Math.min(100, Math.round(((me.wins - nt.floor) / Math.max(1, nt.ceil - nt.floor)) * 100));
              return (
                <div className="mt-2">
                  <p className="text-[12px]">
                    <span className="font-bold" style={{ color: curColor }}>{me.rank}</span>
                    <span className="text-[var(--dim)]"> · {L(lang, `နောက် rank (${nt.name}) အတွက် နိုင် ${nt.needed} ပွဲ လို`, `${nt.needed} more wins to ${nt.name}`)}</span>
                  </p>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-[var(--surface-alt)]">
                    <div className="h-full rounded-full" style={{ width: `${pct}%`, background: RANK_COLORS[nt.name] ?? "#38bdf8" }} />
                  </div>
                  <p className="mt-0.5 text-[10px] text-[var(--dim)]">{me.wins} / {nt.ceil} {L(lang, "အနိုင်", "wins")}</p>
                </div>
              );
            })()}
            <div className="mt-3 grid grid-cols-4 gap-2 text-center">
              {[
                { v: me.total_matches, l: L(lang, "စုစုပေါင်း ပွဲ", "Matches") },
                { v: me.wins, l: L(lang, "အနိုင်", "Wins") },
                { v: me.losses, l: L(lang, "အရှုံး", "Losses") },
                { v: `${me.win_rate}%`, l: "Win rate" },
              ].map((s) => (
                <div key={s.l} className="rounded-lg bg-[var(--surface-alt)] py-2">
                  <p className="font-extrabold text-[#f3d27a]">{s.v}</p>
                  <p className="text-[10px] text-[var(--dim)]">{s.l}</p>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[12px]">⭐ Reputation: <b>{me.reputation}</b>/100 • 🔥 Best streak: {me.best_streak}</p>
            <div className="mt-2 flex items-center gap-2 text-[12px]">
              <span>MLBB ID</span><CopyBtn value={me.mlbb_id} label="MLBB ID" />
              <span>Server</span><CopyBtn value={me.server_id} label="Server ID" />
            </div>
            {achievements.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {achievements.map((a) => <span key={a} className="rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] text-amber-300">{a}</span>)}
              </div>
            )}
          </div>

          <GoogleLinkRow lang={lang} settings={settings} me={me} />

          <div className={`${cardCls} mt-3`}>
            <p className="font-bold">{L(lang, "Profile ပြင်ရန်", "Edit profile")}</p>
            {(!me.mlbb_id || !me.server_id) && (
              <p className="mb-2 rounded-lg border border-amber-400/40 bg-amber-400/10 p-2 text-[12px] text-amber-200">
                ⚠️ {L(lang, "MLBB ID / Server ID မဖြည့်ရသေးပါ — ဖြည့်ပြီးမှ ပွဲတွေ ထောင်/လက်ခံ လို့ရပါမယ်။ အောက်မှာ ဖြည့်ပြီး သိမ်းပါ။", "Your MLBB ID / Server ID are missing — complete them below and save before you can create or accept matches.")}
              </p>
            )}
            <div className="mt-2 grid gap-2">
              <input aria-label="Name" {...FIELDS.updateProfile.name} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} />
              <div className="grid grid-cols-2 gap-2">
                <input aria-label="MLBB ID" {...FIELDS.updateProfile.mlbb_id} inputMode="numeric" className={inputCls} value={mlbbId} onChange={(e) => { setMlbbId(e.target.value); setNameLocked(false); }} placeholder="MLBB ID" />
                <input aria-label="Server ID" {...FIELDS.updateProfile.server_id} inputMode="numeric" className={inputCls} value={serverId} onChange={(e) => { setServerId(e.target.value); setNameLocked(false); }} placeholder="Server ID" />
              </div>
              <label className="block">
                <span className="text-[var(--dim)]">{L(lang, "ဂိမ်းနာမည် (In-game name)", "In-game name")}</span>
                <input aria-label="Game name" {...FIELDS.updateProfile.game_name} className={inputCls} value={gameName} readOnly={nameLocked} onChange={(e) => setGameName(e.target.value)} placeholder={L(lang, "ဂိမ်းထဲက နာမည်", "Your in-game name")} />
              </label>
              {nameLocked && (
                <p className="text-[11px] font-semibold text-[#f3d27a]">🔒 {L(lang, "ဂိမ်းထဲက နာမည်ကို အတည်ယူထားပါတယ် (ID ပြောင်းရင် ပြန် စစ်နိုင်ပါတယ်)", "The in-game name is adopted as-is (change the ID to check again)")}</p>
              )}
              <IgnLookup lang={lang} mlbbId={mlbbId} serverId={serverId} playerId={me.id}
                onFound={(n) => { setGameName(n); setNameLocked(true); }} onFail={() => setNameLocked(false)} />
              <p className="rounded-lg bg-[var(--surface-alt)] p-2 text-[11px] text-[var(--dim)]">
                🏅 {L(lang, `Rank: ${me.rank} — အနိုင်ပွဲ ${me.wins} ပွဲ အပေါ် အခြေခံပြီး အလိုအလျောက် သတ်မှတ်ပါတယ် (ပြင်လို့ မရပါ)`, `Rank: ${me.rank} — set automatically from your ${me.wins} wins (not editable)`)}
              </p>
              <div className="flex gap-2">
                {AVATAR_COLORS.map((c) => (
                  <button key={c} type="button" aria-label={`Color ${c}`} onClick={() => setColor(c)}
                    className={`h-8 w-8 rounded-full ${color === c ? "ring-2 ring-[#e9c767]" : ""}`} style={{ background: c }} />
                ))}
              </div>
              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
                <p className="font-bold">{L(lang, "Profile ပုံ (ဓာတ်ပုံ)", "Profile picture (photo)")}</p>
                <p className="mt-0.5 text-[11px] text-[var(--dim)]">{L(lang, "JPG, PNG, WebP ပဲ ရပါတယ် • အများဆုံး 3MB • ပုံ မရှိရင် အပေါ်က အရောင် disc ကို ပြပါတယ်။ ပုံက profile, match room, leaderboard, challenge board, chat မှာ avatar အဖြစ် ပေါ်ပါမယ်။", "JPG, PNG or WebP only • Max 3MB • Without a photo the color disc above is shown. The photo appears as your avatar in profile, match room, leaderboard, challenge board and chat.")}</p>
                <div className="mt-2 flex items-center gap-3">
                  <Avatar name={me.name} color={color} size={56} imageUrl={avatarPreview || me.avatar_url} />
                  <div className="grid flex-1 gap-1.5">
                    <label className="block">
                      <span className="sr-only">{L(lang, "Profile ပုံ ရွေးရန်", "Choose profile picture")}</span>
                      <input aria-label="Profile picture file" type="file" accept="image/jpeg,image/png,image/webp" className={inputCls}
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (!f) return;
                          const err = validateImageFile(f, lang);
                          if (err) { setAvatarMsg(err); return; }
                          const data = await fileToB64(f);
                          setAvatarPreview(`data:${data.mime};base64,${data.b64}`);
                          avatarUploadMut.mutate({ b64: data.b64, mime: data.mime });
                        }} />
                    </label>
                    {avatarUploadMut.isPending && <p className="text-[var(--dim)]">{L(lang, "တင်နေပါတယ်…", "Uploading…")}</p>}
                    {me.avatar_url && (
                      <button type="button" className={btnDanger} disabled={avatarDeleteMut.isPending} onClick={() => avatarDeleteMut.mutate()}>
                        {L(lang, "ပုံ ဖျက်ပြီး အရောင် disc ပြန်သုံးမည်", "Remove photo — use color disc")}
                      </button>
                    )}
                  </div>
                </div>
                {avatarMsg && <p className={avatarMsg.includes("✓") || avatarMsg.includes("ဖျက်") ? "mt-1 text-emerald-300" : "mt-1 text-[#fb7185]"}>{avatarMsg}</p>}
              </div>
              {msg && <p className="text-emerald-300">{msg}</p>}
              <button type="button" className={btnPrimary} disabled={saveMut.isPending} onClick={() => saveMut.mutate()}>
                {L(lang, "သိမ်းမည်", "Save")}
              </button>
            </div>
          </div>

          <SectionTitle>⭐ {L(lang, "သိမ်းထားသော စည်းကမ်း ပုံစံများ", "Saved rule presets")}</SectionTitle>
          <div className="grid gap-2">
            {savedRules.data?.rules.map((r) => (
              <div key={r.id} className={`${cardCls} flex items-center gap-2`}>
                <div className="flex-1">
                  <p className="font-bold">{r.name}</p>
                  <p className="text-[11px] text-[var(--dim)]">{arenaLabel(lang, r.arena)} • {r.team_size}v{r.team_size} • {heroRuleLabel(lang, r.hero_rule)}{r.custom_rules ? ` • ${r.custom_rules}` : ""}</p>
                </div>
                <button type="button" className={btnDanger} onClick={() => delRuleMut.mutate(r.id)}>{L(lang, "ဖျက်", "Delete")}</button>
              </div>
            ))}
            {savedRules.data?.rules.length === 0 && <p className="text-[var(--dim)]">{L(lang, "မရှိသေးပါ — Challenge ထောင်တဲ့နေရာမှာ သိမ်းနိုင်ပါတယ်", "None yet — save one when creating a challenge")}</p>}
          </div>

          <SectionTitle>👥 {L(lang, "ကျွန်ုပ်၏ သူငယ်ချင်းများ", "My friends")}</SectionTitle>
          {/* Only the player's OWN friends — the Profile area never lists
              other players' accounts (Owner privacy rule). */}
          <div className={`${cardCls} grid gap-2`}>
            {(friends.data?.friends ?? []).map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-2">
                <PlayerAvatar id={p.id} name={p.name} color={p.avatar_color} size={30} imageUrl={p.avatar_url} meId={me.id} />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 font-bold"><PlayerName id={p.id} name={p.name} meId={me.id} className="truncate" /> <PresenceDot online={p.is_online} /></p>
                  <p className="text-[11px] text-[var(--dim)]">{p.rank} • {p.wins}W/{p.losses}L • ID {p.mlbb_id || "—"} ({p.server_id || "—"})</p>
                </div>
                <button type="button" className={`${btnPrimary} px-2.5 py-1.5 text-[12px]`}
                  onClick={() => openChat(p.id)}>
                  💬 Chat
                </button>
                {/* Batch 13 Add.3 (Item 10): directed 1v1 challenge —
                    opens the creation wizard in directed mode for this
                    friend (size fixed at 1). */}
                <button type="button" className={`${btnGhost} px-2.5 py-1.5 text-[12px]`}
                  onClick={() => startDirect(p.id, p.name)}>
                  ⚔️ {L(lang, "1v1 ချမယ်", "Challenge 1v1")}
                </button>
                {/* Batch 13 Add.2: Unfriend with inline confirm — the
                    shared control on the same friendsAction remove path. */}
                <UnfriendButton lang={lang} meId={me.id} targetId={p.id}
                  onChanged={() => {
                    qc.invalidateQueries({ queryKey: ["friends", me.id] });
                    qc.invalidateQueries({ queryKey: ["dmConversations"] });
                    qc.invalidateQueries({ queryKey: ["search"] });
                  }} />
              </div>
            ))}
            {(friends.data?.friends ?? []).length === 0 && (
              <p className="text-[var(--dim)]">{L(lang, "သူငယ်ချင်း မရှိသေးပါ — Home မှာ နာမည် / MLBB ID နဲ့ ရှာပြီး Add Friend လုပ်နိုင်ပါတယ်", "No friends yet — search by name or MLBB ID on Home and tap Add Friend")}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function TeamSection({ lang, me, players }: { lang: Lang; me: Player | null; players: Player[] }) {
  const qc = useQueryClient();
  const [teamName, setTeamName] = useState("");
  const [teamColor, setTeamColor] = useState(AVATAR_COLORS[1]!);
  const [addSel, setAddSel] = useState<Record<number, number>>({});
  const [msg, setMsg] = useState("");
  const q = useQuery({ queryKey: ["teams"], queryFn: () => api.listTeams({}), refetchInterval: 8000 });
  const createMut = useMutation({
    mutationFn: () => api.createTeam({ leader_id: me!.id, name: teamName, color: teamColor }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Team ဖွဲ့ပြီးပါပြီ ✓", "Team created ✓") : r.error); if (!r.ok) toastError(r.error); setTeamName(""); qc.invalidateQueries({ queryKey: ["teams"] }); },
  });
  const memberMut = useMutation({
    mutationFn: (args: { action: "add" | "remove" | "ready" | "disband" | "join"; teamId: number; playerId: number; ready?: boolean }) =>
      api.teamMemberAction({ action: args.action, team_id: args.teamId, player_id: args.playerId, ready: args.ready ?? false }),
    onSuccess: (r) => {
      if (!r.ok) { setMsg(r.error); toastError(r.error); }
      setConfirmDisband(null);
      setConfirmLeave(null);
      qc.invalidateQueries({ queryKey: ["teams"] });
    },
  });
  // Batch 13 Add.2: two-step inline confirms for Disband (leader) and
  // Leave (member) — same arm-then-confirm pattern as the room kick.
  const [confirmDisband, setConfirmDisband] = useState<number | null>(null);
  const [confirmLeave, setConfirmLeave] = useState<number | null>(null);
  const [logoMsg, setLogoMsg] = useState<Record<number, string>>({});
  const logoUploadMut = useMutation({
    mutationFn: (args: { teamId: number; b64: string; mime: string }) => api.uploadTeamLogo({ team_id: args.teamId, image_base64: args.b64, image_mime: args.mime }),
    onSuccess: (r, vars) => { setLogoMsg((prev) => ({ ...prev, [vars.teamId]: r.ok ? L(lang, "Team logo တင်ပြီးပါပြီ ✓", "Team logo uploaded ✓") : r.error })); if (r.ok) qc.invalidateQueries({ queryKey: ["teams"] }); },
    onError: (_e, vars) => setLogoMsg((prev) => ({ ...prev, [vars.teamId]: L(lang, "Logo တင်လို့ မရပါ — ပြန်ကြိုးစားပါ", "Logo upload failed") })),
  });
  const logoDeleteMut = useMutation({
    mutationFn: (teamId: number) => api.deleteTeamLogo({ team_id: teamId }),
    onSuccess: (r, teamId) => { setLogoMsg((prev) => ({ ...prev, [teamId]: r.ok ? L(lang, "Logo ဖျက်ပြီးပါပြီ — အရောင် disc ပြန်သုံးပါမယ်", "Logo removed — color disc restored") : r.error })); if (r.ok) qc.invalidateQueries({ queryKey: ["teams"] }); },
  });
  return (
    <div>
      <SectionTitle>{L(lang, "အဖွဲ့များ (2v2 – 5v5)", "Teams")}</SectionTitle>
      {msg && <p className="mb-2 rounded-lg bg-[var(--surface-alt)] p-2">{msg}</p>}
      {me && (
        <div className={`${cardCls} flex gap-2`}>
          <input aria-label="Team name" {...FIELDS.createTeam.name} className={inputCls} value={teamName} onChange={(e) => setTeamName(e.target.value)} placeholder={L(lang, "Team အမည်", "Team name")} />
          <input aria-label="Team color" type="color" className="h-10 w-12 rounded-lg border border-[var(--border)] bg-[var(--surface-alt)]" value={teamColor} onChange={(e) => setTeamColor(e.target.value)} />
          <button type="button" className={btnPrimary} disabled={!teamName.trim() || createMut.isPending} onClick={() => createMut.mutate()}>
            {L(lang, "ဖွဲ့မည်", "Create")}
          </button>
        </div>
      )}
      <div className="mt-3 grid gap-3">
        {q.data?.teams.map((t) => {
          const isLeader = me && t.leader_id === me.id;
          const isMember = !!me && t.members.some((mm) => mm.player.id === me.id);
          const viewerInAnyTeam = !!me && (q.data?.teams ?? []).some((tt) => tt.members.some((mm) => mm.player.id === me.id));
          const candidates = players.filter((p) => !t.members.some((mm) => mm.player.id === p.id));
          return (
            <div key={t.id} className={cardCls}>
              <div className="flex items-center gap-2">
                <TeamLogo name={t.name} color={t.color} size={40} logoUrl={t.logo_url} />
                <div className="flex-1">
                  <p className="font-extrabold">{t.name}</p>
                  <p className="text-[11px] text-[var(--dim)]">Leader: {t.leader_name} • 🏆 {t.wins} wins • {t.members.length}/5</p>
                </div>
              </div>
              {isLeader ? (
                <div className="mt-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2.5">
                  <p className="font-bold">{L(lang, "Team Logo", "Team Logo")} <span className="text-[11px] font-normal text-[var(--dim)]">{L(lang, "(Leader ပဲ ပြောင်းနိုင်ပါတယ်)", "(Leader only)")}</span></p>
                  <p className="mt-0.5 text-[11px] text-[var(--dim)]">{L(lang, "JPG, PNG, WebP ပဲ • အများဆုံး 3MB • Logo က team စာရင်း, leaderboard top team, tournament bracket မှာ ပေါ်ပါမယ်။ မရှိရင် အရောင် + initial disc ပြပါတယ်။", "JPG, PNG or WebP only • Max 3MB • Shown in team list, top-team leaderboard and tournament brackets. Without one, the color + initial disc is shown.")}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <label className="flex-1">
                      <span className="sr-only">{L(lang, "Team logo ရွေးရန်", "Choose team logo")}</span>
                      <input aria-label={`Team logo file for ${t.name}`} type="file" accept="image/jpeg,image/png,image/webp" className={inputCls}
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.target.value = "";
                          if (!f) return;
                          const err = validateImageFile(f, lang);
                          if (err) { setLogoMsg((prev) => ({ ...prev, [t.id]: err })); return; }
                          const data = await fileToB64(f);
                          logoUploadMut.mutate({ teamId: t.id, b64: data.b64, mime: data.mime });
                        }} />
                    </label>
                    {t.logo_url && (
                      <button type="button" className={btnDanger} disabled={logoDeleteMut.isPending} onClick={() => logoDeleteMut.mutate(t.id)}>
                        {L(lang, "Logo ဖျက်မည်", "Remove logo")}
                      </button>
                    )}
                  </div>
                  {logoUploadMut.isPending && <p className="mt-1 text-[var(--dim)]">{L(lang, "တင်နေပါတယ်…", "Uploading…")}</p>}
                  {logoMsg[t.id] && <p className="mt-1 text-emerald-300">{logoMsg[t.id]}</p>}
                </div>
              ) : (
                <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Logo ကို Team leader ပဲ တင်/ပြောင်း/ဖျက် နိုင်ပါတယ်။", "Only the team leader can upload, change or remove the logo.")}</p>
              )}
              <div className="mt-2 grid gap-1.5">
                {t.members.map((mm) => (
                  <div key={mm.member_id} className="flex items-center gap-2 rounded-lg bg-[var(--surface-alt)] px-2 py-1.5">
                    <Avatar name={mm.player.name} color={mm.player.avatar_color} size={26} imageUrl={mm.player.avatar_url} />
                    <span className="flex flex-1 items-center gap-1.5 font-semibold">{mm.player.name} <PresenceDot online={mm.player.is_online} size={8} /> <span className="text-[11px] font-normal text-[var(--dim)]">{mm.player.rank}</span></span>
                    <span className={mm.ready ? "text-emerald-300" : "text-[var(--dim)]"}>{mm.ready ? "✅ Ready" : "⏳"}</span>
                    {me && mm.player.id === me.id && (
                      <button type="button" className={btnGhost} onClick={() => memberMut.mutate({ action: "ready", teamId: t.id, playerId: me.id, ready: !mm.ready })}>
                        {mm.ready ? "Unready" : "Ready"}
                      </button>
                    )}
                    {isLeader && mm.player.id !== me.id && (
                      <button type="button" className={btnDanger} onClick={() => memberMut.mutate({ action: "remove", teamId: t.id, playerId: mm.player.id })}>
                        {L(lang, "ဖယ်", "Remove")}
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {isLeader && candidates.length > 0 && (
                <div className="mt-2 flex gap-2">
                  <ThemedSelect label="Add member" className="min-w-0 flex-1" value={addSel[t.id] ?? candidates[0]?.id ?? 0}
                    onChange={(v) => setAddSel({ ...addSel, [t.id]: Number(v) })}
                    options={candidates.map((p) => ({ value: p.id, label: `${p.name} (${p.rank})`, color: RANK_COLORS[p.rank] }))} />
                  <button type="button" className={btnPrimary}
                    onClick={() => memberMut.mutate({ action: "add", teamId: t.id, playerId: addSel[t.id] ?? candidates[0]!.id })}>
                    Invite
                  </button>
                </div>
              )}
              {/* Batch 13 Add.2 — DISBAND (leader only): danger-styled,
                  two-step inline confirm. The server deletes the team
                  and every membership atomically and notifies members;
                  on the next poll this card is gone for everyone. */}
              {isLeader && (
                confirmDisband === t.id ? (
                  <div className="mt-3 rounded-xl border border-[#fb4d6d]/50 bg-[#fb4d6d]/10 p-2.5">
                    <p className="font-bold text-rose-200">{L(lang, `"${t.name}" Team ကို တကယ် ဖျက်မှာလား? အဖွဲ့ဝင်အားလုံး ထွက်သွားပါမယ်။`, `Really disband team "${t.name}"? Every member will be removed.`)}</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" className={`${btnDanger} flex-1`} disabled={memberMut.isPending}
                        onClick={() => memberMut.mutate({ action: "disband", teamId: t.id, playerId: me!.id })}>
                        {L(lang, "သေချာတယ် — Team ဖျက်မည်", "Yes, disband")}
                      </button>
                      <button type="button" className={`${btnGhost} flex-1`} onClick={() => setConfirmDisband(null)}>
                        {L(lang, "မလုပ်တော့", "Keep team")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className={`${btnDanger} mt-3 w-full`} onClick={() => setConfirmDisband(t.id)}>
                    🗑️ {L(lang, "Team ဖျက်မည်", "Disband team")}
                  </button>
                )
              )}
              {/* Batch 13 Add.2 — LEAVE (non-leader members): drives the
                  existing teamMemberAction "remove" self path, with the
                  same inline confirm. The leader never sees this — the
                  server rejects leader self-remove and points at
                  Disband instead. */}
              {me && isMember && !isLeader && (
                confirmLeave === t.id ? (
                  <div className="mt-3 rounded-xl border border-[#fb4d6d]/50 bg-[#fb4d6d]/10 p-2.5">
                    <p className="font-bold text-rose-200">{L(lang, `"${t.name}" Team က တကယ် ထွက်မှာလား?`, `Really leave team "${t.name}"?`)}</p>
                    <div className="mt-2 flex gap-2">
                      <button type="button" className={`${btnDanger} flex-1`} disabled={memberMut.isPending}
                        onClick={() => memberMut.mutate({ action: "remove", teamId: t.id, playerId: me.id })}>
                        {L(lang, "သေချာတယ် — ထွက်မည်", "Yes, leave")}
                      </button>
                      <button type="button" className={`${btnGhost} flex-1`} onClick={() => setConfirmLeave(null)}>
                        {L(lang, "မထွက်တော့", "Stay")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <button type="button" className={`${btnDanger} mt-3 w-full`} onClick={() => setConfirmLeave(t.id)}>
                    🚪 {L(lang, "Team မှ ထွက်မည် (Leave)", "Leave team")}
                  </button>
                )
              )}
              {/* Batch 34 — SELF-JOIN: any signed-in player who is not in
                  ANY team yet can take an open slot with one tap (no
                  confirm — leaving again is one tap via Leave above).
                  Hidden when the team is full, when the viewer leads or
                  belongs to this team, or when the viewer already
                  belongs to another team; the server enforces all of
                  these guards regardless. */}
              {me && !isMember && !isLeader && !viewerInAnyTeam && t.members.length < 5 && (
                <button type="button" className={`${btnPrimary} mt-3 w-full`} disabled={memberMut.isPending}
                  onClick={() => memberMut.mutate({ action: "join", teamId: t.id, playerId: me.id })}>
                  🚪 {L(lang, "ဝင်မယ်", "Join")}
                </button>
              )}
            </div>
          );
        })}
        {q.data?.teams.length === 0 && <p className="text-[var(--dim)]">{L(lang, "Team မရှိသေးပါ", "No teams yet")}</p>}
      </div>
    </div>
  );
}

function LeaderboardSection({ lang, me, settings }: { lang: Lang; me: Player | null; settings: Settings }) {
  const [cat, setCat] = useState<"top_player" | "most_wins" | "win_streak" | "top_team" | "champion">("top_player");
  const [period, setPeriod] = useState<"daily" | "weekly" | "monthly" | "all_time">("all_time");
  const q = useQuery({
    queryKey: ["leaderboard", cat, period],
    queryFn: () => api.leaderboard({ category: cat, period }),
    refetchInterval: 10000,
  });
  const cats: { id: typeof cat; label: string }[] = [
    { id: "top_player", label: L(lang, "ထိပ်တန်း", "Top Player") },
    { id: "most_wins", label: L(lang, "အနိုင်အများ", "Most Wins") },
    { id: "win_streak", label: L(lang, "Win Streak", "Win Streak") },
    { id: "top_team", label: L(lang, "ထိပ်တန်း Team", "Top Team") },
    { id: "champion", label: L(lang, "ချန်ပီယံ", "Champion") },
  ];
  const periods: { id: typeof period; label: string }[] = [
    { id: "daily", label: L(lang, "နေ့စဉ်", "Daily") },
    { id: "weekly", label: L(lang, "အပတ်စဉ်", "Weekly") },
    { id: "monthly", label: L(lang, "လစဉ်", "Monthly") },
    { id: "all_time", label: L(lang, "အမြဲ", "All Time") },
  ];
  const unit = cat === "win_streak" ? "streak" : cat === "champion" ? "coins prize" : "wins";
  return (
    <div>
      <SectionTitle>🏆 Leaderboard</SectionTitle>
      <div className="flex flex-wrap gap-1.5">
        {cats.map((c) => (
          <button key={c.id} type="button" onClick={() => setCat(c.id)}
            className={`neon-btn rounded-full px-2.5 py-1.5 ${cat === c.id ? "glow-magenta bg-fuchsia-500 font-bold text-white" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}>
            {c.label}
          </button>
        ))}
      </div>
      <div className="mt-2 flex gap-1.5">
        {periods.map((p) => (
          <button key={p.id} type="button" onClick={() => setPeriod(p.id)}
            className={`neon-btn rounded-full px-2.5 py-1 ${period === p.id ? "bg-[#e9c767] font-bold text-[#03222e]" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}>
            {p.label}
          </button>
        ))}
      </div>
      <div className={`${cardCls} stagger mt-3 divide-y divide-[var(--border)]`} style={leaderboardFrameStyle(settings)}>
        {q.data?.rows.map((r) => (
          <div key={r.rank_no} className="flex items-center gap-2 py-2">
            <span className={`w-6 text-center text-[15px] font-black ${r.rank_no === 1 ? "text-amber-400" : "text-[var(--dim)]"}`}>{r.rank_no}</span>
            <PlayerAvatar id={r.player_id} name={r.name} color={r.color} size={32} imageUrl={r.image_url} meId={me?.id} />
            <div className="flex-1">
              <p className="flex items-center gap-1.5 font-bold"><PlayerName id={r.player_id} name={r.name} meId={me?.id} className="truncate" /> {r.rank_no === 1 && "👑"} {cat !== "top_team" && <PresenceDot online={r.is_online} />}</p>
              <p className="text-[11px] text-[var(--dim)]">{r.detail}</p>
            </div>
            <b className="text-[#f3d27a]">{r.value} <span className="text-[10px] font-normal text-[var(--dim)]">{unit}</span></b>
          </div>
        ))}
        {q.data?.rows.length === 0 && <p className="py-2 text-[var(--dim)]">{L(lang, "ဒီကာလမှာ မှတ်တမ်း မရှိသေးပါ", "No records in this period yet")}</p>}
      </div>
    </div>
  );
}

function ReferralSection({ lang, me }: { lang: Lang; me: Player | null }) {
  const q = useQuery({
    queryKey: ["referral", me?.id],
    queryFn: () => api.getReferral({ player_id: me!.id }),
    enabled: !!me,
    refetchInterval: 8000,
  });
  if (!me) return <p className="text-[var(--dim)]">{L(lang, "အကောင့် အရင် ဖွင့်ပါ", "Create an account first")}</p>;
  const d = q.data;
  return (
    <div>
      <SectionTitle>🎁 {L(lang, "Referral စနစ် (Direct ပဲ)", "Referral (direct only)")}</SectionTitle>
      <div className={`${cardCls} glow-magenta border-fuchsia-400/40`}>
        <p className="text-[var(--dim)]">{L(lang, "သင့် Referral Code", "Your referral code")}</p>
        <div className="mt-1 flex items-center gap-2">
          <p className="flex-1 text-[22px] font-black tracking-widest text-fuchsia-300">{d?.code ?? me.referral_code}</p>
          <CopyBtn value={d?.code ?? me.referral_code} label="Referral code" />
        </div>
        <p className="mt-1 text-[11px] text-[var(--dim)]">
          {L(lang, "သူငယ်ချင်း အကောင့်ဖွင့်ချိန်မှာ ဒီ code ထည့်ခိုင်းပါ။ Code ကို တစ်ကြိမ်ပဲ ချိတ်နိုင်ပြီး နောက် ပြောင်းမရပါ။ Multi-level မဟုတ်ပါ — ကိုယ် တိုက်ရိုက် ဖိတ်သူတွေအတွက်ပဲ ရပါတယ်။", "Friends enter this code at signup. It links once and cannot change. Direct only — no multi-level.")}
        </p>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div className={cardCls}><p className="text-[18px] font-black text-[#f3d27a]">{d?.invited.length ?? 0}</p><p className="text-[10px] text-[var(--dim)]">{L(lang, "ဖိတ်ထားသူ", "Invited")}</p></div>
        <div className={cardCls}><p className="text-[18px] font-black text-emerald-300">{d?.total_earned ?? 0}</p><p className="text-[10px] text-[var(--dim)]">{L(lang, "ရပြီး commission", "Earned")}</p></div>
        <div className={cardCls}><p className="text-[18px] font-black text-amber-300">{d?.percent ?? 1}%</p><p className="text-[10px] text-[var(--dim)]">{L(lang, "Fee မှ %", "of admin fee")}</p></div>
      </div>
      <div className={`${cardCls} mt-3 text-[12px]`}>
        <p className="font-bold">{L(lang, "ဘယ်လို အလုပ်လုပ်လဲ", "How it works")}</p>
        <p className="mt-1 text-[var(--dim)]">
          {L(lang, `ကိုယ် ဖိတ်ထားတဲ့လူ ပွဲနိုင်ပြီး admin က platform fee ရမှ၊ အဲ့ fee ရဲ့ ${d?.percent ?? 1}% ကို commission ရပါတယ်။ ဥပမာ fee 1000 coins ဆိုရင် သင် ${Math.floor(1000 * ((d?.percent ?? 1) / 100))} coins ရ၊ admin ${1000 - Math.floor(1000 * ((d?.percent ?? 1) / 100))} coins ရပါတယ်။ ရှုံးရင် / fee မရရင် commission မရပါ။ Winner ရဲ့ reward ထဲက မဖြတ်ပါ။`, "You earn the set % of the admin's platform fee only when your invited player wins. It never comes out of the winner's prize.")}
        </p>
        <p className="mt-1 text-[var(--dim)]">🛡️ {L(lang, "Fraud ကာကွယ်မှု: ကိုယ့်ကိုယ်ကို refer လုပ်ခြင်း၊ fake account၊ fake match တွေကို admin က စစ်ဆေးပြီး commission ပယ်ဖျက်နိုင်ပါတယ်။", "Fraud protection: self-referrals, fake accounts and fake matches are reviewed by admins.")}</p>
      </div>
      <SectionTitle>{L(lang, "ဖိတ်ထားသူများ", "Invited players")}</SectionTitle>
      <div className="grid gap-2">
        {d?.invited.map((p) => (
          <div key={p.id} className={`${cardCls} flex items-center gap-2`}>
            <span className="flex-1 font-bold">{p.name}</span>
            <span className="text-[var(--dim)]">🏆 {p.wins} wins</span>
            <span className="text-[11px] text-[var(--dim)]">{fmtDate(p.joined_at)}</span>
          </div>
        ))}
        {d?.invited.length === 0 && <p className="text-[var(--dim)]">{L(lang, "မရှိသေးပါ", "None yet")}</p>}
      </div>
      <SectionTitle>{L(lang, "Commission မှတ်တမ်း", "Commission history")}</SectionTitle>
      <div className="grid gap-2">
        {d?.commissions.map((c) => (
          <div key={c.id} className={`${cardCls} flex items-center gap-2`}>
            <div className="flex-1">
              <p className="font-bold">{c.referred_name} • {c.match_code}</p>
              <p className="text-[11px] text-[var(--dim)]">Fee {c.fee_amount} × {c.percent}% = <b className="text-emerald-300">{c.commission} coins</b> • {fmtDate(c.created_at)}</p>
            </div>
            <StatusChip status={c.status} />
          </div>
        ))}
        {d?.commissions.length === 0 && <p className="text-[var(--dim)]">{L(lang, "မှတ်တမ်း မရှိသေးပါ", "No history yet")}</p>}
      </div>
    </div>
  );
}

function NotificationsSection({ lang, me, openMatch, openLobbyInvite, pushHint, onEnablePush }: {
  lang: Lang; me: Player | null; openMatch: (id: number) => void;
  openLobbyInvite: (challengeId: number) => void;
  pushHint?: boolean; onEnablePush?: () => void;
}) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["notifications", me?.id],
    queryFn: () => api.listNotifications({ player_id: me!.id }),
    enabled: !!me,
    refetchInterval: 6000,
  });
  useEffect(() => {
    if (me && q.data && q.data.unread > 0) {
      api.markNotificationsRead({ player_id: me.id }).then(() => qc.invalidateQueries({ queryKey: ["notifications", me.id] }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.data?.unread]);
  // Batch 20: the push-enable hint bar is dismissible forever
  // (localStorage flag checked on mount).
  const [hintDismissed, setHintDismissed] = useState(() => {
    try { return localStorage.getItem("mlbb-push-hint-dismissed") === "1"; } catch { return false; }
  });
  const dismissHint = () => {
    try { localStorage.setItem("mlbb-push-hint-dismissed", "1"); } catch { /* ignore */ }
    setHintDismissed(true);
  };
  if (!me) return <p className="text-[var(--dim)]">{L(lang, "အကောင့် အရင် ဖွင့်ပါ", "Create an account first")}</p>;
  const iconFor = (t: string) =>
    t === "challenge_accepted" ? "⚔️" : t === "ready" ? "✅" : t === "result" ? "🏆" : t === "dispute" ? "⚠️" : t === "tournament" ? "🏆" : t === "referral" ? "🎁" : t === "wallet" ? "🪙" : t === "report" ? "🚩" : "📢";
  return (
    <div>
      <SectionTitle>🔔 {L(lang, "အကြောင်းကြားချက်များ", "Notifications")}</SectionTitle>
      <p className="text-[11px] text-[var(--dim)]">{L(lang, "ဖုန်း ပိတ်ထားချိန် ရောက်လာတဲ့ အကြောင်းကြားချက်တွေလည်း ဒီမှာ ပြန်တွေ့ရပါမယ်။ နှိပ်ရင် match room ကို တန်းရောက်ပါမယ်။", "Notifications that arrive while your phone is off are kept here. Tap one to jump to its match room.")}</p>
      {pushHint && !hintDismissed && (
        <div className="mt-2 flex items-center gap-1.5 rounded-xl border border-[#caa12f55] bg-[var(--surface-alt)] px-2 py-1.5">
          <p className="min-w-0 flex-1 text-[11px]">🔔 ဖုန်း ပိတ်ထားချိန်ပါ noti ရချင်ရင် Push ဖွင့်ပါ</p>
          <button type="button" className="neon-btn shrink-0 rounded-lg bg-[#e9c767] px-2 py-1 text-[11px] font-extrabold text-[#03222e]" onClick={onEnablePush}>
            ဖွင့်မယ်
          </button>
          <button type="button" aria-label="ပိတ်မယ်" className="neon-btn flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] text-[var(--dim)]" onClick={dismissHint}>
            ✕
          </button>
        </div>
      )}
      <div className="mt-2 grid gap-2">
        {q.data?.notifications.map((n) => (
          <button key={n.id} type="button" disabled={!n.match_id && !(n.type === "invite" && n.challenge_id)}
            aria-label={n.match_id ? `${n.title} — ${L(lang, "ပွဲထဲဝင်မယ်", "Enter match")}` : n.challenge_id ? `${n.title} — ${L(lang, "Lobby ဝင်ကြည့်မယ်", "Open lobby")}` : n.title}
            onClick={() => {
              if (n.match_id) openMatch(n.match_id);
              else if (n.type === "invite" && n.challenge_id) openLobbyInvite(n.challenge_id);
            }}
            className={`${cardCls} neon-btn w-full text-left ${n.is_read ? "opacity-70" : "border-[#caa12f88]"}`}>
            <p className="font-bold">{iconFor(n.type)} {n.title}</p>
            {n.body && <p className="text-[12px] text-[var(--dim)]">{n.body}</p>}
            <p className="text-[10px] text-[var(--dim)]">{fmtDate(n.created_at)}</p>
            {n.match_id ? (
              <span className="mt-2 inline-block rounded-lg bg-[#e9c767] px-3 py-1.5 text-[12px] font-extrabold text-[#03222e]">
                ⚔️ {L(lang, "ပွဲထဲဝင်မယ်", "Enter match")} ›
              </span>
            ) : n.type === "invite" && n.challenge_id ? (
              <span className="mt-2 inline-block rounded-lg bg-[#e9c767] px-3 py-1.5 text-[12px] font-extrabold text-[#03222e]">
                🚪 {L(lang, "Lobby ဝင်ကြည့်မယ်", "Open lobby")} ›
              </span>
            ) : null}
          </button>
        ))}
        {q.data?.notifications.length === 0 && <p className="text-[var(--dim)]">{L(lang, "အကြောင်းကြားချက် မရှိသေးပါ", "No notifications yet")}</p>}
      </div>
    </div>
  );
}

function HistorySection({ lang, me, openMatch }: { lang: Lang; me: Player | null; openMatch: (id: number) => void }) {
  const q = useQuery({
    queryKey: ["history", me?.id],
    queryFn: () => api.matchHistory({ player_id: me!.id }),
    enabled: !!me,
  });
  if (!me) return <p className="text-[var(--dim)]">{L(lang, "အကောင့် အရင် ဖွင့်ပါ", "Create an account first")}</p>;
  return (
    <div>
      <SectionTitle>🕘 {L(lang, "Match မှတ်တမ်း (၇ ရက်အတွင်း)", "Match history (last 7 days)")}</SectionTitle>
      <p className="mb-2 text-[11px] text-[var(--dim)]">{L(lang, "ပြီးဆုံးပြီး ၇ ရက်အတွင်း ပွဲများကို ဒီမှာ ပြန်ကြည့်/report လုပ်နိုင်ပါတယ်။ ၇ ရက်ကျော်ရင် အသေးစိတ် အလိုအလျောက် ဖျက်ပါတယ် (အနိုင်အရှုံး မှတ်တမ်းများ မပျက်ပါ)။", "Completed matches stay here for 7 days — open one to see full detail or report it. Details auto-delete after 7 days; your win/loss record never does.")}</p>
      <div className="grid gap-2">
        {q.data?.matches.map((m) => {
          // Batch 27 (Job 7): minimal rows — descriptor, opponent name(s),
          // my W/L and amount, finished time. My side/outcome come from
          // the participant snapshot when present, else the leader columns.
          const myPart = m.participants.find((pt) => pt.player_id === me.id);
          const mySide = myPart ? myPart.side : m.player_a.id === me.id ? "A" : "B";
          const winnerPart = m.winner_id != null ? m.participants.find((pt) => pt.player_id === m.winner_id) : undefined;
          const winnerSide = winnerPart ? winnerPart.side : m.winner_id === m.player_a.id ? "A" : m.winner_id === m.player_b.id ? "B" : null;
          const won = m.status === "completed" && winnerSide !== null && winnerSide === mySide;
          const isDraw = m.status === "completed" && m.finish_reason === "draw";
          const drawShare = myPart ? myPart.payout_amount : Math.floor((m.pot - m.fee_amount) / 2);
          const oppNames = (mySide === "A" ? m.team_b_roster : m.team_a_roster).map((r) => r.player.name);
          const oppLabel = oppNames.length > 0 ? oppNames.join(", ") : (mySide === "A" ? m.player_b.name : m.player_a.name);
          const myAmount = m.status !== "completed" ? 0 : isDraw ? drawShare : won ? (myPart ? myPart.payout_amount : m.per_winner_share) : -m.stake;
          return (
            <button key={m.id} type="button" onClick={() => openMatch(m.id)} className={`${cardCls} neon-btn w-full text-left`}>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[11px] text-[#f3d27a]">{m.code}</span>
                <StatusChip status={m.status} />
                <span className="ml-auto text-[11px] text-[var(--dim)]">{m.completed_at ? fmtYangon(m.completed_at) : fmtDate(m.created_at)}</span>
              </div>
              <p className="mt-1 flex items-center gap-2">
                <RoleArtImg heroRule={m.hero_rule} size={26} />
                <span>{matchDescriptor(lang, m)} vs <b>{oppLabel}</b></span>
                {m.status === "completed" && (isDraw
                  ? <b className="text-sky-300"> • 🤝 {L(lang, "သရေ", "DRAW")} +{myAmount.toLocaleString()} 🪙</b>
                  : <b className={won ? "text-emerald-300" : "text-rose-300"}> • {won ? "WIN 🏆" : "LOSE"} {won ? `+${myAmount.toLocaleString()}` : myAmount.toLocaleString()} 🪙</b>)}
              </p>
              {m.status === "completed" && m.finish_reason === "forfeit_ready" && (
                <p className="mt-0.5 text-[11px] font-bold text-rose-300">⏳ {L(lang, "Ready မနှိပ်လို့ အရှုံးသတ်မှတ် (forfeit)", "Decided by ready-forfeit")}</p>
              )}
            </button>
          );
        })}
        {q.data?.matches.length === 0 && <p className="text-[var(--dim)]">{L(lang, "မှတ်တမ်း မရှိသေးပါ", "No history yet")}</p>}
      </div>
    </div>
  );
}

function HelpSection({ lang, me, settings }: { lang: Lang; me: Player | null; settings?: Settings }) {
  const qc = useQueryClient();
  const [topic, setTopic] = useState("Match rules");
  const [message, setMessage] = useState("");
  const [sent, setSent] = useState("");
  const tickets = useQuery({
    queryKey: ["tickets", me?.id],
    queryFn: () => api.ticketsAction({ action: "list", player_id: me?.id ?? null, name: "", topic: "", message: "", ticket_id: 0, reply: "" }),
  });
  const createMut = useMutation({
    mutationFn: () => api.ticketsAction({ action: "create", player_id: me?.id ?? null, name: me?.name ?? "", topic, message, ticket_id: 0, reply: "" }),
    onSuccess: () => { setSent(L(lang, "Ticket ပို့ပြီးပါပြီ ✓", "Ticket sent ✓")); setMessage(""); qc.invalidateQueries({ queryKey: ["tickets", me?.id] }); },
  });
  const faqs: { t: string; b: string }[] = [
    { t: L(lang, "Match စည်းကမ်း", "Match rules"), b: L(lang, "နှစ်ဖက်လုံး Ready ဖြစ်မှ ပွဲစပါတယ်။ ပွဲစပြီး သတ်မှတ်ချိန် (ပုံမှန် ၅ မိနစ်) ကျော်မှ ရလဒ် တင်နိုင်ပါတယ်။ ရလဒ် မတူရင် dispute ပွင့်ပြီး admin ဆုံးဖြတ်ပါတယ်။", "Both sides must be Ready. Results unlock after the set delay (default 5 min). Mismatched results open a dispute for admin review.") },
    { t: L(lang, "Coin နဲ့ Fee", "Coins & fees"), b: L(lang, "Match လက်ခံတာနဲ့ stake ကို lock လုပ်ပါတယ်။ Cancel ဆို အပြည့် refund ရပါတယ်။ Platform fee ကို ပွဲမစခင် preview ပြပြီး match စတာနဲ့ lock လုပ်ပါတယ်။", "Stakes lock on accept and refund fully on cancel. The platform fee is previewed before the match and locked at start.") },
    { t: L(lang, "အကောင့် ပြဿနာ", "Account problems"), b: L(lang, "MLBB ID / Server ID မှားရင် Profile မှာ ပြင်နိုင်ပါတယ်။ Ban ခံရရင် support ticket ပို့ပြီး အယူခံနိုင်ပါတယ်။", "Fix MLBB / Server ID in Profile. If banned, appeal via a support ticket.") },
    { t: L(lang, "Dispute ဖြစ်ရင်", "Disputes"), b: L(lang, "Screenshot သက်သေ တင်ထားပါ။ Admin က စစ်ဆေးပြီး winner သတ်မှတ်ပေးပါတယ်။ ဆုံးဖြတ်ချက် မချမချင်း coin တွေ lock ထားဆဲပါ။", "Upload screenshot evidence. Coins stay locked until an admin decides.") },
  ];
  return (
    <div>
      <SectionTitle>❓ {L(lang, "အကူအညီ စင်တာ", "Help center")}</SectionTitle>
      <div className="grid gap-2">
        {faqs.map((f) => (
          <div key={f.t} className={cardCls}>
            <p className="font-bold">{f.t}</p>
            <p className="mt-0.5 text-[12px] text-[var(--dim)]">{f.b}</p>
          </div>
        ))}
      </div>
      <div className={`${cardCls} mt-3`}>
        <p className="font-bold">{L(lang, "Support Ticket ပို့ရန်", "Send a support ticket")}</p>
        <div className="mt-2 grid gap-2">
          <ThemedSelect label="Ticket topic" value={topic} onChange={(v) => setTopic(v)}
            options={["Match rules", "Account problem", "Technical error", "Dispute process", "Wallet / coins", "Other"].map((t) => ({ value: t, label: t }))} />
          <textarea aria-label="Ticket message" className={inputCls} rows={3} value={message} onChange={(e) => setMessage(e.target.value)} placeholder={L(lang, "ပြဿနာကို ရေးပါ…", "Describe your issue…")} />
          {sent && <p className="text-emerald-300">{sent}</p>}
          <button type="button" className={btnPrimary} disabled={!message.trim() || createMut.isPending} onClick={() => createMut.mutate()}>
            {L(lang, "ပို့မည်", "Send ticket")}
          </button>
        </div>
      </div>
      <SectionTitle>{L(lang, "ကျွန်ုပ်၏ Ticket များ", "My tickets")}</SectionTitle>
      <div className="grid gap-2">
        {tickets.data?.tickets.map((t) => (
          <div key={t.id} className={cardCls}>
            <div className="flex items-center gap-2">
              <p className="flex-1 font-bold">{t.topic}</p>
              <StatusChip status={t.status} />
            </div>
            <p className="text-[12px] text-[var(--dim)]">{t.message}</p>
            {t.reply && <p className="mt-1 rounded-lg bg-[var(--surface-alt)] p-2 text-[12px]">💬 Admin: {t.reply}</p>}
            <p className="text-[10px] text-[var(--dim)]">{fmtDate(t.created_at)}</p>
          </div>
        ))}
        {tickets.data?.tickets.length === 0 && <p className="text-[var(--dim)]">{L(lang, "Ticket မရှိသေးပါ", "No tickets yet")}</p>}
      </div>
      <div className={`${cardCls} mt-3 text-[11px] text-[var(--dim)]`}>
        <p className="font-bold text-[var(--text)]">📜 Terms / Privacy — v{settings?.terms_version ?? "1"} • Rules — v{settings?.rules_version ?? "1"}</p>
        <p className="mt-1">{L(lang, "အကောင့် ဖွင့်ချိန်နဲ့ match လက်ခံချိန်မှာ စည်းကမ်းတွေကို သဘောတူရပါတယ်။ စည်းကမ်း ပြောင်းရင် version အသစ် သိမ်းထားပြီး စပြီးသား match တွေမှာ အရင် version ပဲ သက်ရောက်ပါတယ်။ လိမ်လည်ခြင်း၊ fake screenshot၊ တမင် disconnect လုပ်ခြင်းတို့ကို ban အထိ အရေးယူနိုင်ပါတယ်။", "You agree to the rules at signup and when accepting a match. Rule changes are versioned; started matches keep the version they began under. Fraud, fake screenshots and intentional disconnects can lead to bans.")}</p>
        {settings?.terms_text && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-[var(--surface-alt)] p-2">{settings.terms_text}</p>}
        {settings?.rules_text && <p className="mt-2 whitespace-pre-wrap rounded-lg bg-[var(--surface-alt)] p-2">{settings.rules_text}</p>}
      </div>
    </div>
  );
}

/* ---------- Pre-Owner Google setup window ---------- */
// Reachable from the More menu ONLY while the Google setup is unconfirmed
// (the bootstrap window: any signed-in player may submit a Client ID,
// which stays pending until confirmed). Copy is deliberately neutral —
// it explains how to submit a Client ID, never how Owner/admin
// confirmation works. Once the setup is confirmed this entry disappears.
function GoogleSetupWindow({ lang, me, settings }: { lang: Lang; me: Player; settings: Settings }) {
  const qc = useQueryClient();
  const [clientId, setClientId] = useState("");
  const [msg, setMsg] = useState("");
  const submitMut = useMutation({
    mutationFn: (values: Record<string, string>) =>
      api.updateSettings({ actor: me.name, confirmed: false, totp_code: "", values }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "တင်ပြီးပါပြီ ✓ — အတည်ပြုချက် စောင့်ပါ။", "Submitted ✓ — awaiting confirmation.") : r.error);
      if (r.ok) qc.invalidateQueries();
    },
  });
  return (
    <div className={`${cardCls} mt-3`}>
      <p className="font-bold">⚙️ Google Login Setup</p>
      {settings.google_setup_state === "pending" ? (
        <div className="mt-1 grid gap-1.5">
          <p className="text-[12px] text-amber-200">
            ⏳ {L(lang, "Pending setup ရှိနေပါပြီ — အတည်ပြုချက် စောင့်နေပါတယ်။", "A setup is pending — awaiting confirmation.")}
          </p>
          <p className="text-[11px] text-[var(--dim)]">
            Client ID: …{settings.google_pending_client_id.slice(-16)} • {L(lang, "တင်သူ", "Submitted by")}: {settings.google_setup_by_name || "—"} • {settings.google_setup_at ? fmtDate(settings.google_setup_at) : ""}
          </p>
          {msg && <p>{msg}</p>}
        </div>
      ) : (
        <div className="mt-1 grid gap-2">
          {settings.google_setup_state === "rejected" && (
            <p className="text-[12px] text-[#fb7185]">{L(lang, "အရင် setup ကို ပယ်လိုက်ပါပြီ — Client ID ပြန်တင်နိုင်ပါတယ်။", "The previous setup was rejected — you can submit a Client ID again.")}</p>
          )}
          <ol className="list-decimal pl-4 text-[11px] text-[var(--dim)]">
            <li>{L(lang, "Google Cloud Console → Credentials → OAuth client ID (Web) ဆောက်ပြီး ဒီ site origin ထည့်ပါ။", "Create an OAuth Web client in Google Cloud Console and add this site's origin.")}</li>
            <li>{L(lang, "Client ID က public identifier ပါ (လျှို့ဝှက် မဟုတ်ပါ) — အောက်မှာ တင်ပါ။ တင်ပြီးရင် ပြောင်းလို့ မရတော့ပါ။", "The Client ID is a public identifier (not a secret) — submit it below. Once submitted it cannot be overwritten.")}</li>
          </ol>
          <input aria-label="Google Client ID" className={inputCls} value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="xxxxx.apps.googleusercontent.com" />
          <button type="button" className={btnPrimary} disabled={!clientId.trim() || submitMut.isPending}
            onClick={() => submitMut.mutate({ google_client_id: clientId.trim(), google_enabled: "1" })}>
            {L(lang, "Client ID တင်မည်", "Submit Client ID")}
          </button>
          {msg && <p>{msg}</p>}
        </div>
      )}
    </div>
  );
}

/* ---------- Admin ---------- */

type AdminSec = "overview" | "prices" | "topups" | "withdrawals" | "diamond" | "tournaments" | "players" | "reports" | "tickets" | "content" | "system";

function AdminSection({ lang, me, settings, players: _players }: {
  lang: Lang;
  me: Player | null;
  settings: Settings;
  // Batch 21 (C): the players prop stays in the signature (callers
  // still pass it) but the Players section no longer renders it —
  // it is search-first via adminSearchPlayers now.
  players: Player[];
}) {
  const qc = useQueryClient();
  const actor = me?.name ?? "admin";
  const isAdminRole = !!me && ["owner", "admin", "moderator", "support"].includes(me.role);
  const isOwnerUser = me?.role === "owner";
  const isAdminUser = me?.role === "admin";
  const admin = useQuery({ queryKey: ["admin"], queryFn: () => api.getAdmin({}), enabled: isAdminRole, refetchInterval: 8000 });
  const disputes = useQuery({ queryKey: ["disputes"], queryFn: () => api.listDisputes({}), enabled: isAdminRole, refetchInterval: 8000 });
  const reports = useQuery({ queryKey: ["reports"], queryFn: () => api.listReports({}), enabled: isAdminRole, refetchInterval: 8000 });
  const allTickets = useQuery({
    queryKey: ["tickets-admin"],
    queryFn: () => api.ticketsAction({ action: "list", player_id: null, name: "", topic: "", message: "", ticket_id: 0, reply: "" }),
    enabled: isAdminRole,
  });
  const tours = useQuery({ queryKey: ["tournaments"], queryFn: () => api.listTournaments({}), enabled: isAdminRole });
  const purchaseReqs = useQuery({
    queryKey: ["purchase-requests"],
    queryFn: () => api.listPurchaseRequests({}),
    enabled: isAdminRole,
    refetchInterval: 8000,
  });
  const withdrawReqs = useQuery({
    queryKey: ["withdraw-requests"],
    queryFn: () => api.listWithdrawRequests({}),
    enabled: isAdminRole,
    refetchInterval: 8000,
  });
  const diamondAdmin = useQuery({
    queryKey: ["diamond-orders"],
    queryFn: () => api.listDiamondOrders({}),
    enabled: isAdminRole,
    refetchInterval: 8000,
  });
  // The Telegram chat id no longer ships in the public bootstrap settings
  // (security fix) — the gated getAdmin payload is its only client source.
  useEffect(() => {
    const cid = admin.data?.settings.telegram_chat_id;
    if (cid) setTgChatId(cid);
  }, [admin.data?.settings.telegram_chat_id]);

  const [sec, setSec] = useState<AdminSec>("overview");
  const [confirm, setConfirm] = useState(false);
  const [msg, setMsg] = useState("");
  const [annMy, setAnnMy] = useState(settings.announcement_my);
  const [annEn, setAnnEn] = useState(settings.announcement_en);
  const [bannerTitle, setBannerTitle] = useState(settings.banner_title);
  const [bannerSub, setBannerSub] = useState(settings.banner_subtitle);
  const [fees, setFees] = useState<Record<string, { type: string; value: string }>>({
    "1v1": { type: settings.fee_1v1_type, value: settings.fee_1v1_value },
    classic: { type: settings.fee_classic_type, value: settings.fee_classic_value },
    brawl: { type: settings.fee_brawl_type, value: settings.fee_brawl_value },
  });
  const [refPct, setRefPct] = useState(String(settings.referral_percent));
  const [packagesText, setPackagesText] = useState(JSON.stringify(settings.packages));
  // Feature batch (items 7+8 + winner-share amendment): Cashback and
  // VIP fee-tier settings, seeded from the live settings.
  const [cashbackPct, setCashbackPct] = useState(String(settings.cashback_percent));
  const [cashbackWinShare, setCashbackWinShare] = useState(String(settings.cashback_winner_share_percent));
  const [vipProAt, setVipProAt] = useState(String(settings.vip_pro_matches));
  const [vipEliteAt, setVipEliteAt] = useState(String(settings.vip_elite_matches));
  const [vipBasicRate, setVipBasicRate] = useState(String(settings.vip_basic_rate));
  const [vipProRate, setVipProRate] = useState(String(settings.vip_pro_rate));
  const [vipEliteRate, setVipEliteRate] = useState(String(settings.vip_elite_rate));
  const [bannedHeroes, setBannedHeroes] = useState(settings.banned_heroes);
  const [heroRules, setHeroRules] = useState(settings.custom_hero_rules);
  const [readyTimeout, setReadyTimeout] = useState(String(settings.ready_timeout_min));
  const [rulesVersion, setRulesVersion] = useState(settings.rules_version);
  const [accentColor, setAccentColor] = useState(settings.accent);
  const [tgBot, setTgBot] = useState(settings.telegram_bot);
  const [turnUrl, setTurnUrl] = useState(settings.turn_url);
  const [turnUser, setTurnUser] = useState("");
  const [turnCred, setTurnCred] = useState("");
  const [turnRestSecret, setTurnRestSecret] = useState("");
  const [tgText, setTgText] = useState("");
  const [tName, setTName] = useState("");
  const [tPrize, setTPrize] = useState(10000);
  const [tRules, setTRules] = useState("");
  const [tSize, setTSize] = useState(5);
  const [tType, setTType] = useState<"solo" | "team">("solo");
  const [tStart, setTStart] = useState("");
  const [tBanner, setTBanner] = useState(0);
  // Feature batch (item 7b): tournament entry fee in coins (0 = free).
  const [tFee, setTFee] = useState(0);
  const [replyText, setReplyText] = useState<Record<number, string>>({});
  const [adjustAmt, setAdjustAmt] = useState<Record<number, number>>({});
  // Batch 21 (C): Admin Players is search-first — no player list is
  // fetched or rendered until staff submit a search (player ID /
  // username / MLBB ID) against adminSearchPlayers.
  const [playerQuery, setPlayerQuery] = useState("");
  const [playerSearchQ, setPlayerSearchQ] = useState("");
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  const playerSearch = useQuery({
    queryKey: ["admin-player-search", playerSearchQ],
    queryFn: () => api.adminSearchPlayers({ query: playerSearchQ }),
    enabled: isAdminRole && playerSearchQ.trim().length > 0,
  });
  const searchedPlayers = playerSearch.data?.players ?? [];
  const selectedPlayer = searchedPlayers.find((p) => p.id === selectedPlayerId) ?? null;
  // Batch 32: admin account lookup detail (push subscription count +
  // last seen) for the selected player. The list itself stays on
  // adminSearchPlayers (moderators keep their search); lookupPlayer
  // is Owner/Admin only.
  const lookupDetailQ = useQuery({
    queryKey: ["admin-player-lookup", selectedPlayerId],
    queryFn: () => api.lookupPlayer({ query: String(selectedPlayerId) }),
    enabled: (isOwnerUser || isAdminUser) && selectedPlayerId !== null,
  });
  const lookupDetail = lookupDetailQ.data?.players?.[0] ?? null;
  // Batch 33: MLBB ID audit — counts + flagged list (Owner/Admin only).
  // getMlbbAudit is a cheap read (no lookups); runMlbbAudit checks 10
  // accounts per call, so runAudit loops until remaining = 0.
  const auditQ = useQuery({
    queryKey: ["mlbb-audit"],
    queryFn: () => api.getMlbbAudit({}),
    enabled: isOwnerUser || isAdminUser,
    refetchInterval: 15000,
  });
  const deletedQ = useQuery({
    queryKey: ["mlbb-deleted"],
    queryFn: () => api.listDeletedAccounts({}),
    enabled: isOwnerUser || isAdminUser,
  });
  // Batch 39: လချုပ် (monthly summary) — "" = the current Yangon month
  // (the server resolves it); ‹ › navigation sets an explicit month
  // and can never go past the current month. The 60s refetch rolls
  // the card to the new month automatically when the month changes.
  const [summaryMonth, setSummaryMonth] = useState("");
  const monthlyQ = useQuery({
    queryKey: ["monthly-summary", summaryMonth],
    queryFn: () => api.getMonthlySummary({ month: summaryMonth }),
    enabled: isOwnerUser || isAdminUser,
    refetchInterval: 60000,
  });
  const [reportDelId, setReportDelId] = useState<number | null>(null);
  const [auditRunning, setAuditRunning] = useState(false);
  const [auditProgress, setAuditProgress] = useState("");
  const runAudit = async () => {
    if (auditRunning) return;
    setAuditRunning(true);
    setAuditProgress("");
    try {
      let totalChecked = 0;
      // No-progress guard: if a call checks accounts but remaining does
      // not shrink, the lookup is not answering — stop instead of
      // re-checking the same 10 accounts forever.
      let lastRemaining = Number.POSITIVE_INFINITY;
      for (let i = 0; i < 100; i++) {
        const r = await api.runMlbbAudit({});
        if (!r.ok) { setMsg(r.error); break; }
        totalChecked += r.checked;
        setAuditProgress(L(lang, `${totalChecked} ခု စစ်ပြီးပါပြီ, ကျန် ${r.remaining} ခု`, `${totalChecked} checked, ${r.remaining} left`));
        if (r.remaining <= 0 || r.checked === 0) break;
        if (r.remaining >= lastRemaining) {
          setAuditProgress(L(lang, `${totalChecked} ခု စစ်ပြီးပါပြီ, ကျန် ${r.remaining} ခု — lookup မရလို့ နောက်မှ ပြန်စစ်ပါ`, `${totalChecked} checked, ${r.remaining} left — lookup unavailable, retry later`));
          break;
        }
        lastRemaining = r.remaining;
      }
      qc.invalidateQueries();
    } finally {
      setAuditRunning(false);
    }
  };
  const [pinCode, setPinCode] = useState("");
  // Batch 32: delete-account flow — same discipline as the other
  // sensitive admin mutations (security confirmation + PIN).
  const [deleteConfirmId, setDeleteConfirmId] = useState<number | null>(null);
  const deleteMut = useMutation({
    mutationFn: (id: number) => api.deletePlayer({ player_id: id, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "အကောင့် ဖျက်ပြီးပါပြီ ✓ — ban မဟုတ်ပါ, အသစ်ပြန်ဖွင့်လို့ရပါတယ်", "Account deleted ✓ — not a ban, they can re-register") : r.error);
      if (r.ok) { setSelectedPlayerId(null); setDeleteConfirmId(null); setPlayerSearchQ(""); qc.invalidateQueries(); }
    },
    onError: () => setMsg(L(lang, "ဖျက်လို့ မရပါ", "Delete failed")),
  });
  // Batch 47: per-player minimum keep balance — same confirm + PIN
  // discipline. The input is kept as raw text per player so an EMPTY
  // value can mean "clear the override" (NULL → global rule).
  const [minKeepAmt, setMinKeepAmt] = useState<Record<number, string>>({});
  const minKeepMut = useMutation({
    mutationFn: (args: { id: number; value: number | null }) =>
      api.setPlayerMinKeep({ player_id: args.id, min_keep_balance: args.value, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "ချန်ထားရမယ့် အနည်းဆုံး balance သတ်မှတ်ပြီးပါပြီ ✓", "Min keep balance saved ✓") : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) qc.invalidateQueries();
    },
    onError: () => setMsg(L(lang, "သိမ်းလို့ မရပါ", "Save failed")),
  });
  const [tgToken, setTgToken] = useState("");
  const [tgChatId, setTgChatId] = useState(settings.telegram_chat_id);
  const [tgChannelUrl, setTgChannelUrl] = useState(settings.telegram_channel_url);
  // Batch 27 (Job 1): Recovery page control (CONTENT keys — Admin can edit).
  const [recoveryOn, setRecoveryOn] = useState(settings.recovery_enabled);
  const [recoveryUser, setRecoveryUser] = useState(settings.recovery_telegram_username);
  const [googleClientId, setGoogleClientId] = useState(settings.google_client_id);
  const [googleEnabledUi, setGoogleEnabledUi] = useState(settings.google_enabled);
  const [termsText, setTermsText] = useState(settings.terms_text);
  const [rulesText, setRulesText] = useState(settings.rules_text);
  const [termsVersion, setTermsVersion] = useState(settings.terms_version);
  // Batch 51: Admin PIN set/change form — the PIN is the ONLY second
  // factor (Authenticator/TOTP removed entirely). A first set needs
  // the security confirmation only; a change also needs the current
  // PIN (pinOld).
  const [pinNew, setPinNew] = useState("");
  const [pinOld, setPinOld] = useState("");
  const [pinMsg, setPinMsg] = useState("");
  const [restoreText, setRestoreText] = useState("");
  const [restoreCode, setRestoreCode] = useState("");
  // Money upgrade state
  const [rateKyat, setRateKyat] = useState(String(settings.coin_rate_kyat));
  const [wdFeePct, setWdFeePct] = useState(String(settings.withdraw_fee_percent));
  const [wdMin, setWdMin] = useState(String(settings.withdraw_min_coins));
  const [wdDailyCap, setWdDailyCap] = useState(String(settings.withdraw_max_coins_per_day));
  const [topMin, setTopMin] = useState(String(settings.topup_min_coins));
  const [topMax, setTopMax] = useState(String(settings.topup_max_coins));
  const [kpayPhone, setKpayPhone] = useState(settings.kpay_phone);
  const [wavePhone, setWavePhone] = useState(settings.wave_phone);
  const [kpayName, setKpayName] = useState(settings.kpay_name);
  const [waveName, setWaveName] = useState(settings.wave_name);
  const [purReason, setPurReason] = useState<Record<number, string>>({});
  const [wdReason, setWdReason] = useState<Record<number, string>>({});
  const [zoomProof, setZoomProof] = useState("");
  // Part D (D2): which report row's decision view is expanded, and the
  // full-size image (report screenshot / result evidence) being viewed.
  const [openReportId, setOpenReportId] = useState(0);
  const [reportZoom, setReportZoom] = useState("");
  const [topupFilter, setTopupFilter] = useState<"pending" | "all">("pending");
  const [wdFilter, setWdFilter] = useState<"pending" | "all">("pending");
  const [qrBusy, setQrBusy] = useState("");
  // Feature batch state: min stake, fixed rule sets (mode × size), slideshow
  const [chMinStake, setChMinStake] = useState(String(settings.challenge_min_stake_coins));
  const [fixedRuleLists, setFixedRuleLists] = useState<Record<FixedRuleSetId, string[]>>({
    classic_1: settings.fixed_rules.classic_1,
    classic_2: settings.fixed_rules.classic_2,
    classic_3: settings.fixed_rules.classic_3,
    classic_4: settings.fixed_rules.classic_4,
    classic_5: settings.fixed_rules.classic_5,
    brawl: settings.fixed_rules.brawl,
    mode_1v1: settings.fixed_rules.mode_1v1,
  });
  const [newFixedRule, setNewFixedRule] = useState<Record<string, string>>({});
  const [slideBusy, setSlideBusy] = useState(0);
  const [wizardArtBusy, setWizardArtBusy] = useState("");
  const [bgmBusy, setBgmBusy] = useState(false);
  const [tPresets, setTPresets] = useState<string[]>([]);

  const updMut = useMutation({
    mutationFn: (values: Record<string, string>) => api.updateSettings({ actor, confirmed: confirm, totp_code: pinCode, values }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "သိမ်းပြီးပါပြီ ✓", "Saved ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const tgTestMut = useMutation({
    mutationFn: (mode: "test" | "stats") => api.telegramTest({ actor, mode }),
    onSuccess: (r) => setMsg(r.ok ? L(lang, "Telegram ပို့ပြီးပါပြီ ✓", "Telegram sent ✓") : r.error),
  });
  // Batch 51: set/change the admin's own PIN — the security
  // confirmation alone gates a first set; a change also carries the
  // current PIN (old_pin). No Authenticator code anywhere anymore.
  const pinMut = useMutation({
    mutationFn: () =>
      api.adminPinAction({ action: "set", player_id: me!.id, pin: pinNew, old_pin: pinOld, confirmed: confirm }),
    onSuccess: (r) => {
      setPinMsg(r.ok ? L(lang, "PIN သတ်မှတ်ပြီးပါပြီ ✓ — အရေးကြီး action တွေမှာ PIN ရိုက်ရုံပါပဲ", "PIN saved ✓ — critical actions now take your PIN") : r.error);
      if (r.ok) { setPinNew(""); setPinOld(""); qc.invalidateQueries(); }
    },
    onError: () => setPinMsg(L(lang, "PIN သိမ်းလို့ မရပါ", "Could not save the PIN")),
  });
  const backupMut = useMutation({
    mutationFn: (action: "export" | "snapshot") =>
      api.backupAction({ action, actor, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r, action) => {
      if (!r.ok) { setMsg(r.error); return; }
      if (action === "export" && r.payload) {
        const blob = new Blob([r.payload], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `mlbb-backup-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        setMsg(L(lang, `Backup export ဒေါင်းလုပ်ပြီးပါပြီ (${r.size_bytes.toLocaleString()} bytes)`, "Backup exported"));
      } else {
        setMsg(`${L(lang, "Backup snapshot ဆောက်ပြီးပါပြီ", "Snapshot created")}: ${r.code}`);
      }
      qc.invalidateQueries();
    },
  });
  const decidePurchaseMut = useMutation({
    mutationFn: (args: { id: number; decision: "approve" | "reject" }) =>
      api.decidePurchase({ request_id: args.id, decision: args.decision, reason: purReason[args.id] ?? "", confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "ဆုံးဖြတ်ပြီးပါပြီ ✓", "Decided ✓") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const decideWithdrawMut = useMutation({
    mutationFn: (args: { id: number; decision: "paid" | "reject" }) =>
      api.decideWithdraw({ request_id: args.id, decision: args.decision, reason: wdReason[args.id] ?? "", confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "ဆုံးဖြတ်ပြီးပါပြီ ✓", "Decided ✓") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const [diaReason, setDiaReason] = useState<Record<number, string>>({});
  const [diaFilter, setDiaFilter] = useState<"pending" | "all">("pending");
  const [grantEmail, setGrantEmail] = useState("");
  const [grantRole, setGrantRole] = useState<"admin" | "moderator" | "support">("support");
  const staffGrantMut = useMutation({
    mutationFn: (args: { mode: "add" | "revoke"; email: string; role?: "admin" | "moderator" | "support" | "owner" }) =>
      api.staffGrantAction({ mode: args.mode, email: args.email, role: args.role ?? "support", confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "Staff grant ပြင်ပြီးပါပြီ ✓", "Staff grant updated ✓") : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) setGrantEmail("");
      qc.invalidateQueries();
    },
  });
  const [pkgEditId, setPkgEditId] = useState(0);
  const [pkgName, setPkgName] = useState("");
  const [pkgDiamonds, setPkgDiamonds] = useState(86);
  const [pkgBonus, setPkgBonus] = useState("");
  const [pkgPrice, setPkgPrice] = useState(1000);
  const [pkgSort, setPkgSort] = useState(0);
  const [pkgEnabled, setPkgEnabled] = useState(true);
  const decideDiamondMut = useMutation({
    mutationFn: (args: { id: number; decision: "fulfill" | "reject" }) =>
      api.decideDiamondOrder({ order_id: args.id, decision: args.decision, reason: diaReason[args.id] ?? "", confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "ဆုံးဖြတ်ပြီးပါပြီ ✓", "Decided ✓") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const savePkgMut = useMutation({
    mutationFn: () => api.saveDiamondPackage({
      id: pkgEditId, name: pkgName, diamonds: pkgDiamonds, bonus_text: pkgBonus,
      price_coins: pkgPrice, enabled: pkgEnabled, sort: pkgSort,
      confirmed: confirm, totp_code: pinCode,
    }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "Package သိမ်းပြီးပါပြီ ✓", "Package saved ✓") : r.error);
      if (r.ok) { setPkgEditId(0); setPkgName(""); setPkgBonus(""); }
      qc.invalidateQueries();
    },
  });
  const deletePkgMut = useMutation({
    mutationFn: (id: number) => api.deleteDiamondPackage({ id, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Package ဖျက်ပြီးပါပြီ ✓", "Package deleted ✓") : r.error); qc.invalidateQueries(); },
  });
  const qrMut = useMutation({
    mutationFn: async (args: { method: "kpay" | "wave"; file: File }) => {
      const { b64, mime } = await fileToB64(args.file);
      return api.uploadPaymentQr({ method: args.method, image_base64: b64, image_mime: mime, confirmed: confirm, totp_code: pinCode });
    },
    onSuccess: (r) => { setQrBusy(""); setMsg(r.ok ? L(lang, "QR တင်ပြီးပါပြီ ✓", "QR uploaded ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
    onError: () => { setQrBusy(""); setMsg(L(lang, "QR တင်လို့ မရပါ", "QR upload failed")); },
  });
  const qrDelMut = useMutation({
    mutationFn: (method: "kpay" | "wave") => api.deletePaymentQr({ method, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "QR ဖျက်ပြီးပါပြီ ✓", "QR removed ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const slideMut = useMutation({
    mutationFn: async (args: { slot: number; file: File }) => {
      const { b64, mime } = await fileToB64(args.file);
      return api.uploadSlideImage({ slot: args.slot, image_base64: b64, image_mime: mime, confirmed: confirm, totp_code: pinCode });
    },
    onSuccess: (r) => { setSlideBusy(0); setMsg(r.ok ? L(lang, "Slideshow ပုံ တင်ပြီးပါပြီ ✓", "Slideshow image uploaded ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
    onError: () => { setSlideBusy(0); setMsg(L(lang, "ပုံ တင်လို့ မရပါ", "Image upload failed")); },
  });
  const slideDelMut = useMutation({
    mutationFn: (slot: number) => api.deleteSlideImage({ slot, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Slideshow ပုံ ဖျက်ပြီးပါပြီ — မူရင်း hero ပုံ ပြန်သုံးပါမယ် ✓", "Slideshow image removed — default hero restored ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const wizardArtMut = useMutation({
    mutationFn: async (args: { slot: WizardArtSlot; file: File }) => {
      const { b64, mime } = await fileToB64(args.file);
      return api.uploadWizardArt({ slot: args.slot, image_base64: b64, image_mime: mime, confirmed: confirm, totp_code: pinCode });
    },
    onSuccess: (r) => { setWizardArtBusy(""); setMsg(r.ok ? L(lang, "Wizard ပုံ တင်ပြီးပါပြီ ✓", "Wizard image uploaded ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
    onError: () => { setWizardArtBusy(""); setMsg(L(lang, "ပုံ တင်လို့ မရပါ", "Image upload failed")); },
  });
  const wizardArtDelMut = useMutation({
    mutationFn: (slot: WizardArtSlot) => api.deleteWizardArt({ slot, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Wizard ပုံ ဖျက်ပြီးပါပြီ — မူရင်း ပုံ ပြန်သုံးပါမယ် ✓", "Wizard image removed — default restored ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  // Feature batch (item 9): home header + tile art, same discipline.
  const [homeArtBusy, setHomeArtBusy] = useState("");
  const homeArtMut = useMutation({
    mutationFn: async (args: { slot: HomeArtSlot; file: File }) => {
      const { b64, mime } = await fileToB64(args.file);
      return api.uploadHomeArt({ slot: args.slot, image_base64: b64, image_mime: mime, confirmed: confirm, totp_code: pinCode });
    },
    onSuccess: (r) => { setHomeArtBusy(""); setMsg(r.ok ? L(lang, "Home ပုံ တင်ပြီးပါပြီ ✓", "Home image uploaded ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
    onError: () => { setHomeArtBusy(""); setMsg(L(lang, "ပုံ တင်လို့ မရပါ", "Image upload failed")); },
  });
  const homeArtDelMut = useMutation({
    mutationFn: (slot: HomeArtSlot) => api.deleteHomeArt({ slot, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Home ပုံ ဖျက်ပြီးပါပြီ — မူရင်း ပုံ ပြန်သုံးပါမယ် ✓", "Home image removed — default restored ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  // Batch 31: other-page art + leaderboard frame, same discipline.
  const [pageArtBusy, setPageArtBusy] = useState("");
  const [frameColorDraft, setFrameColorDraft] = useState(settings.leaderboard_frame_color);
  const pageArtMut = useMutation({
    mutationFn: async (args: { slot: PageArtSlot; file: File }) => {
      const { b64, mime } = await fileToB64(args.file);
      return api.uploadPageArt({ slot: args.slot, image_base64: b64, image_mime: mime, confirmed: confirm, totp_code: pinCode });
    },
    onSuccess: (r) => { setPageArtBusy(""); setMsg(r.ok ? L(lang, "Page ပုံ တင်ပြီးပါပြီ ✓", "Page image uploaded ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
    onError: () => { setPageArtBusy(""); setMsg(L(lang, "ပုံ တင်လို့ မရပါ", "Image upload failed")); },
  });
  const pageArtDelMut = useMutation({
    mutationFn: (slot: PageArtSlot) => api.deletePageArt({ slot, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Page ပုံ ဖျက်ပြီးပါပြီ — မူရင်း ပုံ ပြန်သုံးပါမယ် ✓", "Page image removed — default restored ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const frameColorMut = useMutation({
    mutationFn: (color: string) => api.setLeaderboardFrameColor({ color, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Leaderboard ဘောင် အရောင် ပြင်ပြီးပါပြီ ✓", "Leaderboard frame color updated ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const bgmMut = useMutation({
    mutationFn: async (args: { name: string; file: File }) => {
      const { b64, mime } = await fileToB64(args.file);
      // Some pickers hand back an empty/generic mime — fall back to the
      // extension so the server's magic-byte check gets a real type.
      const ext = args.file.name.split(".").pop()?.toLowerCase() ?? "";
      const byExt: Record<string, string> = { mp3: "audio/mpeg", ogg: "audio/ogg", m4a: "audio/mp4", wav: "audio/wav" };
      const audioMime = mime.startsWith("audio/") ? mime : (byExt[ext] ?? mime);
      return api.uploadBgmTrack({ name: args.name, audio_base64: b64, audio_mime: audioMime, confirmed: confirm, totp_code: pinCode });
    },
    onSuccess: (r) => { setBgmBusy(false); setMsg(r.ok ? L(lang, "သီချင်း တင်ပြီးပါပြီ ✓", "Track uploaded ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
    onError: () => { setBgmBusy(false); setMsg(L(lang, "သီချင်း တင်လို့ မရပါ", "Track upload failed")); },
  });
  const bgmDelMut = useMutation({
    mutationFn: (index: number) => api.deleteBgmTrack({ index, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "သီချင်း ဖျက်ပြီးပါပြီ ✓", "Track removed ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const bgmToggleMut = useMutation({
    mutationFn: (enabled: boolean) => api.setBgmEnabled({ enabled, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "BGM setting ပြင်ပြီးပါပြီ ✓", "BGM setting updated ✓") : r.error); if (r.ok) qc.invalidateQueries(); },
  });
  const sweepMut = useMutation({
    mutationFn: () => api.sweepTimeouts({ totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, `Sweep ပြီးပါပြီ — ${r.acted} ခု လုပ်ဆောင်ခဲ့ပါတယ်`, `Sweep done — ${r.acted} acted on`) : r.error); qc.invalidateQueries(); },
  });
  const restoreMut = useMutation({
    mutationFn: () => api.backupAction({ action: "restore", actor, confirmed: confirm, totp_code: pinCode, payload_in: restoreText, snapshot_code: restoreCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Restore အောင်မြင်ပါပြီ ✓ — data ပြန်စစ်ပါ", "Restore done ✓ — please re-check the data") : r.error); qc.invalidateQueries(); },
  });
  const disputeMut = useMutation({
    // Dispute resolution moves the pot, so it carries the section's
    // security confirmation + PIN like the other money mutations.
    // winnerId: a player id = win award, 0 = refund both, −1 = draw.
    // The optional penalty (fine and/or perm-ban of one participant)
    // is attached ONLY to a win award — never to refund/draw.
    mutationFn: (args: { matchId: number; winnerId: number; penaltyPlayerId?: number; penaltyFine?: number; penaltyBan?: boolean; penaltyStrike?: boolean }) =>
      api.resolveDispute({
        match_id: args.matchId, winner_id: args.winnerId, actor, confirmed: confirm, totp_code: pinCode,
        penalty_player_id: args.winnerId > 0 ? (args.penaltyPlayerId ?? 0) : 0,
        penalty_fine: args.winnerId > 0 ? (args.penaltyFine ?? 0) : 0,
        penalty_ban: args.winnerId > 0 ? (args.penaltyBan ?? false) : false,
        penalty_strike: args.winnerId > 0 ? (args.penaltyStrike ?? false) : false,
      }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Dispute ဆုံးဖြတ်ပြီးပါပြီ ✓", "Dispute resolved ✓") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  // Punish add-on UI state, per dispute match: which winner side the
  // penalty block is armed for (0 = hidden), the target participant,
  // the fine text and the ban flag.
  const [penArm, setPenArm] = useState<Record<number, number>>({});
  const [penPlayer, setPenPlayer] = useState<Record<number, number>>({});
  const [penFine, setPenFine] = useState<Record<number, string>>({});
  const [penBan, setPenBan] = useState<Record<number, boolean>>({});
  // Feature batch (item 5): dispute penalty can also record a strike.
  const [penStrike, setPenStrike] = useState<Record<number, boolean>>({});
  // Batch 35 (Item 4): tournament delete — which row's confirm block is
  // open (0 = none) and whether entry fees are refunded on delete.
  const [tourDelId, setTourDelId] = useState(0);
  const [tourDelRefund, setTourDelRefund] = useState(false);
  const reportMut = useMutation({
    // perm_ban via reports carries the Owner + confirm + PIN gate
    // server-side (same as adminPlayerAction), so forward them here.
    // "uphold" (Batch 28) is a money outcome with the SAME gate.
    mutationFn: (args: { id: number; action: "none" | "warning" | "temp_ban" | "perm_ban" | "uphold" }) =>
      api.resolveReport({ report_id: args.id, action: args.action, actor, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { if (!r.ok) toastError(L(lang, "Report ဆုံးဖြတ်လို့ မရပါ — Owner/confirmation/PIN လိုတာ ဖြစ်နိုင်ပါတယ်", "Could not resolve the report — it may need the Owner, confirmation, or your PIN")); qc.invalidateQueries(); },
  });
  const reportWinMut = useMutation({
    // Batch 35 (Item 1): award the linked match's win from the Report
    // detail — winnerId is the side leader's player id, −1 = draw,
    // 0 = refund both. Owner/Admin + confirm + PIN gate server-side,
    // same as a dispute resolution.
    mutationFn: (args: { reportId: number; winnerId: number }) =>
      api.resolveReportWinner({ report_id: args.reportId, winner_id: args.winnerId, actor, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Match အနိုင်ရသူ ဆုံးဖြတ်ပြီးပါပြီ ✓", "Match winner decided ✓") : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const playerMut = useMutation({
    mutationFn: (args: { pid: number; action: "warn" | "temp_ban" | "perm_ban" | "unban" | "adjust_coins" | "set_role" | "flag_suspicious" | "clear_suspicious" | "add_strike"; amount?: number; role?: string }) =>
      api.adminPlayerAction({ actor, player_id: args.pid, action: args.action, amount: args.amount ?? 0, role: args.role ?? "player", confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? "✓ Done" : r.error); if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const tourMut = useMutation({
    mutationFn: () =>
      api.createTournament({
        actor, name: tName, prize: tPrize,
        rules: [...tPresets, tRules.trim()].filter(Boolean).join("\n"),
        team_size: tSize,
        entry_type: tType, starts_at: new Date(tStart).toISOString(), banner_idx: tBanner,
        entry_fee_coins: Math.max(0, Math.floor(tFee) || 0),
      }),
    onSuccess: (r) => { setMsg(r.ok ? L(lang, "Tournament ဖန်တီးပြီးပါပြီ ✓", "Tournament created ✓") : r.error); qc.invalidateQueries(); },
  });
  const tourDelMut = useMutation({
    // Batch 35 (Item 4): delete a tournament (Owner/Admin + confirm +
    // PIN server-side). refund = entry fees credited back to entrants
    // in the currency each paid; off = deleted with no refund.
    mutationFn: (args: { id: number; refund: boolean }) =>
      api.deleteTournament({ tournament_id: args.id, refund: args.refund, actor, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => {
      setMsg(r.ok
        ? L(lang, `Tournament ဖျက်ပြီးပါပြီ ✓${r.refunded_entries > 0 ? ` — ဝင်ထားသူ ${r.refunded_entries} ယောက်ကို ဝင်ကြေး ပြန်ပေးပြီး (🪙 ${r.refunded_coins} / ⭐ ${r.refunded_points})` : ""}`, `Tournament deleted ✓${r.refunded_entries > 0 ? ` — entry fees refunded to ${r.refunded_entries} entrants (🪙 ${r.refunded_coins} / ⭐ ${r.refunded_points})` : ""}`)
        : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) setTourDelId(0);
      qc.invalidateQueries();
    },
  });
  const reportDelMut = useMutation({
    // Batch 39: delete a saved monthly report — Owner/Admin + confirm
    // + PIN server-side, and the server refuses entries younger than
    // 10 days (the button only renders on deletable entries).
    mutationFn: (id: number) => api.deleteMonthlyReport({ id, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => {
      setMsg(r.ok ? L(lang, "Monthly report ဖျက်ပြီးပါပြီ ✓", "Monthly report deleted ✓") : r.error);
      if (!r.ok) toastError(r.error);
      if (r.ok) setReportDelId(null);
      qc.invalidateQueries();
    },
  });
  const bracketMut = useMutation({
    mutationFn: (tid: number) => api.generateBracket({ tournament_id: tid, actor }),
    onSuccess: (r) => { setMsg(r.ok ? "Bracket ✓" : r.error); qc.invalidateQueries(); },
  });
  const bracketWinMut = useMutation({
    mutationFn: (args: { bid: number; winner: string }) => api.setBracketWinner({ bracket_id: args.bid, winner: args.winner, actor }),
    onSuccess: (r) => { if (!r.ok) toastError(r.error); qc.invalidateQueries(); },
  });
  const tgMut = useMutation({
    mutationFn: () => api.telegramPost({ actor, text: tgText, confirmed: confirm, totp_code: pinCode }),
    onSuccess: (r) => { setMsg(r.ok ? (r.telegram_sent ? L(lang, "Telegram + in-app ကြေညာချက် ပို့ပြီးပါပြီ ✓", "Posted to Telegram + in-app ✓") : r.error || L(lang, "In-app ကြေညာချက် တင်ပြီးပါပြီ", "Posted in-app")) : r.error); qc.invalidateQueries(); },
  });
  const ticketReplyMut = useMutation({
    mutationFn: (tid: number) => api.ticketsAction({ action: "reply", player_id: null, name: "", topic: "", message: "", ticket_id: tid, reply: replyText[tid] ?? "" }),
    onSuccess: () => qc.invalidateQueries(),
  });

  // No admin surface for non-staff: the section simply does not exist
  // for plain players (no menu entry, no gate/lock screen). The pre-Owner
  // Google setup window that used to live behind this gate moved to its
  // own More-menu entry, visible only while setup is unconfirmed.
  if (!isAdminRole) return null;
  const h = admin.data?.health;
  const money = admin.data?.money;
  const pendingPur = purchaseReqs.data?.requests.filter((r) => r.status === "pending") ?? [];
  const pendingWd = withdrawReqs.data?.requests.filter((r) => r.status === "pending") ?? [];
  const pendingDia = diamondAdmin.data?.orders.filter((o) => o.status === "pending") ?? [];
  // Batch 35 (Item 2): a handled report leaves the Admin list right away
  // — the default list shows only cases still awaiting a decision
  // (every resolve mutation invalidates the query, so the refetch drops
  // the resolved row immediately).
  const openReports = (reports.data?.reports ?? []).filter((r) => r.status !== "resolved");
  const secs: { id: AdminSec; label: string; badge?: number }[] = [
    { id: "overview", label: L(lang, "📊 Overview", "📊 Overview") },
    { id: "prices", label: L(lang, "💰 ဈေးနှုန်း", "💰 Prices") },
    { id: "topups", label: L(lang, "🧾 ငွေဖြည့်", "🧾 Top-ups"), badge: pendingPur.length },
    { id: "withdrawals", label: L(lang, "💸 ငွေထုတ်", "💸 Withdrawals"), badge: pendingWd.length },
    { id: "diamond", label: L(lang, "💎 Diamond", "💎 Diamond"), badge: pendingDia.length },
    { id: "tournaments", label: L(lang, "🏆 ပြိုင်ပွဲ", "🏆 Tournaments") },
    { id: "players", label: L(lang, "👥 Players", "👥 Players") },
    { id: "reports", label: L(lang, "⚠️ Reports", "⚠️ Reports"), badge: (h?.pending_reports ?? 0) + (h?.pending_disputes ?? 0) },
    { id: "tickets", label: L(lang, "🎫 Tickets", "🎫 Tickets"), badge: h?.open_tickets ?? 0 },
    { id: "content", label: L(lang, "🎨 Content", "🎨 Content") },
    { id: "system", label: L(lang, "⚙️ System", "⚙️ System") },
  ];
  return (
    <div className="mt-4 overflow-hidden rounded-3xl border border-violet-400/40 bg-[#0c0918] shadow-[0_0_40px_rgba(139,92,246,0.15)]">
      {/* Admin shell header — deliberately distinct from the player UI */}
      <div className="border-b border-violet-400/30 bg-gradient-to-r from-violet-700/40 via-fuchsia-700/25 to-amber-600/25 p-3">
        <div className="flex items-center gap-2">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-violet-500/30 text-[18px]">🛠️</span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-black tracking-wide text-violet-100">ADMIN CONTROL CENTER</p>
            <p className="text-[11px] text-violet-200/70">{me?.name} • {me?.role} • {admin.data?.settings.fixed_admin_email || settings.fixed_admin_email}</p>
          </div>
          <span className="rounded-full bg-violet-500/25 px-2 py-0.5 text-[10px] font-bold text-violet-100">STAFF ONLY</span>
        </div>
        <div className="scrollbar-none -mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-0.5">
          {secs.map((s) => (
            <button key={s.id} type="button" onClick={() => setSec(s.id)}
              className={`relative shrink-0 rounded-full px-3 py-1.5 text-[12px] font-bold ${sec === s.id ? "bg-violet-500 text-white shadow-[0_0_12px_rgba(139,92,246,0.6)]" : "border border-violet-300/25 bg-black/30 text-violet-100/80"}`}>
              {s.label}
              {!!s.badge && s.badge > 0 && (
                <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fb4d6d] px-1 text-[9px] font-black text-white">{s.badge}</span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="p-3">
        <label className="flex items-center gap-2 rounded-xl border border-amber-400/40 bg-amber-400/10 p-2.5">
          <input type="checkbox" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} />
          <span>🔐 {L(lang, "Security confirmation — Fee, wallet, ban, emergency စတဲ့ အရေးကြီး လုပ်ဆောင်ချက်တွေ အတွက် ဒါကို အရင် ဖွင့်ပါ", "Security confirmation — required for critical actions (fees, wallet, bans, emergency)")}</span>
        </label>
        {(me?.role === "owner" || me?.role === "admin" || me?.role === "moderator" || me?.role === "support") && (
          <div className="mt-2 flex items-center gap-2">
            <span className="text-[var(--dim)]">🔑 {L(lang, "PIN (၆ လုံး)", "PIN (6 digits)")}</span>
            <input aria-label="PIN (6 digits) for critical actions" inputMode="numeric" maxLength={6}
              className={`${inputCls} w-32`} value={pinCode} onChange={(e) => setPinCode(e.target.value.replace(/\D/g, ""))}
              placeholder="123456" />
            <span className="text-[11px] text-[var(--dim)]">{L(lang, "အရေးကြီး action တွေမှာ PIN (၆ လုံး) ထည့်ပါ", "Critical actions need your PIN (6 digits)")}</span>
          </div>
        )}
        {/* Batch 51 (was the Batch 46 TOTP nudge): persistent setup
            nudge — shown on EVERY Admin visit to an owner/admin who
            has NOT set an Admin PIN yet. Batch 51 removed TOTP, so the
            PIN is the only second factor: without one, every sensitive
            action is blocked server-side. The banner only points at
            the PIN card below; it never touches the login flow. */}
        {(me?.role === "owner" || me?.role === "admin") && !me?.pin_set && (
          <div className="mt-2 rounded-xl border-2 border-amber-400 bg-amber-400/15 p-3">
            <p className="font-bold text-amber-200">⚠️ {L(lang, "PIN မသတ်မှတ်ရသေးပါ — အရေးကြီး action တွေ လုပ်လို့ မရပါ", "No PIN set yet — critical actions are blocked")}</p>
            <p className="mt-1 text-[12px] text-amber-100/90">
              {L(lang, "သင့် Admin အကောင့်မှာ PIN မသတ်မှတ်ရသေးပါ။ PIN မရှိရင် ပိုက်ဆံထုတ်၊ အကောင့်ဖျက် စတဲ့ အရေးကြီး လုပ်ဆောင်ချက်တွေကို လုပ်လို့ မရပါ (server က ပိတ်ထားပါတယ်)။ PIN (၆ လုံး) သတ်မှတ်ထားရင် အဲဒီ action တွေမှာ PIN ပါ လိုတာကြောင့် login session တစ်ခုတည်းနဲ့ မရတော့ပါ။", "Your admin account has no PIN set. Without one, every critical action — payouts, account deletion — is blocked by the server. With a 6-digit PIN set, those actions also need your PIN, so a stolen session alone is not enough.")}
            </p>
            <button
              type="button"
              className="neon-btn glow-gold mt-2 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-[12px] font-bold text-[var(--on-accent)]"
              onClick={() => {
                setSec("system");
                window.setTimeout(() => {
                  document.getElementById("admin-2fa-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
                }, 80);
              }}
            >
              🔢 {L(lang, "PIN သတ်မှတ်ရန် သွားမည်", "Go set your PIN")}
            </button>
          </div>
        )}
        {msg && <p className="mt-2 rounded-lg bg-[var(--surface-alt)] p-2">{msg}</p>}

        {sec === "overview" && (
          <div className="mt-3 grid gap-3">
            {money && (
              <div className={cardCls}>
                <p className="font-bold">💵 {L(lang, "ဒီနေ့ ငွေ အချုပ် (UTC day)", "Today's money (UTC day)")}</p>
                <div className="mt-2 grid grid-cols-2 gap-2 text-center">
                  <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <p className="text-[17px] font-black text-emerald-300">🪙 {money.topups_today_coins.toLocaleString()}</p>
                    <p className="text-[10px] text-[var(--dim)]">{L(lang, `ငွေဖြည့် အတည်ပြီး ${money.topups_today_count} ခု`, `Top-ups approved (${money.topups_today_count})`)}</p>
                  </div>
                  <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <p className="text-[17px] font-black text-[#f3d27a]">{money.withdrawals_today_kyat.toLocaleString()} Ks</p>
                    <p className="text-[10px] text-[var(--dim)]">{L(lang, `ငွေထုတ် ပေးပြီး ${money.withdrawals_today_count} ခု`, `Withdrawals paid (${money.withdrawals_today_count})`)}</p>
                  </div>
                  <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <p className="text-[17px] font-black text-amber-300">🪙 {money.fees_today_coins.toLocaleString()}</p>
                    <p className="text-[10px] text-[var(--dim)]">{L(lang, "ဒီနေ့ platform fee ဝင်ငွေ (coins)", "Platform fee income today (coins)")}</p>
                  </div>
                  <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <p className="text-[17px] font-black text-fuchsia-300">🪙 {(h?.total_fees ?? 0).toLocaleString()}</p>
                    <p className="text-[10px] text-[var(--dim)]">{L(lang, "စုစုပေါင်း fee (coins)", "Total fees, all time (coins)")}</p>
                  </div>
                </div>
              </div>
            )}
            <div className={cardCls}>
              <p className="font-bold">⏳ {L(lang, "ဆုံးဖြတ်ရန် စောင့်နေသည်များ", "Pending queues")}</p>
              <div className="mt-2 grid gap-1.5">
                {([
                  { n: money?.pending_topups ?? 0, label: L(lang, "ငွေဖြည့် တောင်းဆိုချက်", "Top-up requests"), target: "topups" as AdminSec },
                  { n: money?.pending_withdrawals ?? 0, label: L(lang, "ငွေထုတ် တောင်းဆိုချက်", "Withdrawal requests"), target: "withdrawals" as AdminSec },
                  { n: h?.pending_disputes ?? 0, label: L(lang, "Dispute", "Disputes"), target: "reports" as AdminSec },
                  { n: h?.pending_reports ?? 0, label: L(lang, "Report", "Reports"), target: "reports" as AdminSec },
                  { n: h?.open_tickets ?? 0, label: L(lang, "Ticket", "Tickets"), target: "tickets" as AdminSec },
                ]).map((q) => (
                  <button key={q.label} type="button" onClick={() => setSec(q.target)}
                    className="neon-btn flex items-center gap-2 rounded-lg bg-[var(--surface-alt)] px-2.5 py-2 text-left">
                    <span className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1.5 text-[12px] font-black ${q.n > 0 ? "bg-[#fb4d6d] text-white" : "bg-slate-500/30 text-slate-300"}`}>{q.n}</span>
                    <span className="flex-1 font-semibold">{q.label}</span>
                    <span className="text-[#f3d27a]">→</span>
                  </button>
                ))}
              </div>
              <button type="button" className={`${btnGhost} mt-2`} disabled={sweepMut.isPending} onClick={() => sweepMut.mutate()}>
                ⏰ {L(lang, "Sweep — timeout + ၂၄ နာရီ ကျော် ငွေ request တွေ သက်တမ်းကုန်/ပြန်အမ်း", "Run sweep — timeouts + 24h money expiry/refunds")}
              </button>
            </div>
            {h && (
              <div className="grid grid-cols-3 gap-2 text-center">
                {[
                  { v: h.online_players, l: "Online" },
                  { v: h.total_players, l: "Players" },
                  { v: h.active_matches, l: "Active matches" },
                  { v: h.pending_disputes, l: "Disputes" },
                  { v: h.pending_reports, l: "Reports" },
                  { v: h.open_tickets, l: "Tickets" },
                ].map((s) => (
                  <div key={s.l} className={cardCls}>
                    <p className="text-[17px] font-black text-[#f3d27a]">{s.v}</p>
                    <p className="text-[10px] text-[var(--dim)]">{s.l} • DB {h.db_status}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {sec === "prices" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <p className="font-bold">💰 {L(lang, "Platform Fee / Referral / Packages (Owner/Admin)", "Fees, referral & packages")}</p>
              <div className="mt-2 grid gap-2">
                {(["1v1", "classic", "brawl"] as const).map((a) => (
                  <div key={a} className="flex items-center gap-2">
                    <span className="w-16 font-semibold">{arenaLabel(lang, a)}</span>
                    <ThemedSelect label={`Fee type ${a}`} className="min-w-0 flex-1" value={fees[a]!.type}
                      onChange={(v) => setFees({ ...fees, [a]: { ...fees[a]!, type: v } })}
                      options={[
                        { value: "percent", label: "% (percent)" },
                        { value: "fixed", label: "Fixed coins" },
                      ]} />
                    <input aria-label={`Fee value ${a}`} type="number" className={inputCls} value={fees[a]!.value}
                      onChange={(e) => setFees({ ...fees, [a]: { ...fees[a]!, value: e.target.value } })} />
                  </div>
                ))}
                <div className="flex items-center gap-2">
                  <span className="w-32 font-semibold">Referral %</span>
                  <input aria-label="Referral percent" type="number" step="0.1" className={inputCls} value={refPct} onChange={(e) => setRefPct(e.target.value)} />
                </div>
                <label className="block">
                  <span className="text-[var(--dim)]">Coin packages (JSON: [{`{"coins":100,"price":1000}`}])</span>
                  <textarea aria-label="Coin packages JSON" className={inputCls} rows={2} value={packagesText} onChange={(e) => setPackagesText(e.target.value)} />
                </label>
                <button type="button" className={btnPrimary} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({
                    fee_1v1_type: fees["1v1"]!.type, fee_1v1_value: fees["1v1"]!.value,
                    fee_classic_type: fees.classic!.type, fee_classic_value: fees.classic!.value,
                    fee_brawl_type: fees.brawl!.type, fee_brawl_value: fees.brawl!.value,
                    referral_percent_x100: String(Math.round((Number(refPct) || 0) * 100)),
                    packages: packagesText,
                  })}>
                  {L(lang, "Fee သိမ်းမည် (confirmation လိုပါတယ်)", "Save fees (confirmation required)")}
                </button>
                <p className="text-[11px] text-[var(--dim)]">{L(lang, "Fee အသစ်က match အသစ်တွေအတွက်ပဲ သက်ရောက်ပါတယ်။", "New fees apply to future matches only.")}</p>
              </div>
            </div>

            <div className={cardCls}>
              <p className="font-bold">⭐ {L(lang, "Cashback Point + VIP Fee (Owner/Admin)", "Cashback Points & VIP fees")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "ပွဲပြီးရင် ဖြတ်ထားတဲ့ Fee ရဲ့ Cashback % ကို Point အဖြစ် ပြန်ပေးပါတယ်။ အနိုင်ဘက် ဝေစု % က အနိုင်ရတဲ့ဘက်ကို သွားပြီး ကျန်တာ အရှုံးဘက်ကို သွားပါတယ် (သရေဆိုရင် အားလုံး အညီအမျှ ခွဲပါတယ်)။ VIP နှုန်းတွေဟာ percent ပုံစံ ပွဲတွေမှာ ကစားသမား တစ်ယောက်ချင်းစီ တကယ် ဖြတ်တဲ့ Fee နှုန်းတွေ ဖြစ်ပါတယ် (လွန်ခဲ့တဲ့ ၇ ရက်အတွင်း ပြီးခဲ့တဲ့ ပွဲအရေအတွက်ပေါ် မူတည်ပါတယ်)။", "After a match, Cashback % of the charged fee is returned as Points. The winner-side share % goes to the winning side and the rest to the losing side (a draw splits equally among everyone). The VIP rates are the per-player fee rates real percent-mode matches charge, by completed matches in the last 7 days.")}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "Cashback % (Fee ရဲ့ ရာခိုင်နှုန်း)", "Cashback % (of the fee)")}</span>
                  <input aria-label="Cashback percent" type="number" min={0} max={100} className={inputCls} value={cashbackPct} onChange={(e) => setCashbackPct(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "အနိုင်ဘက် ဝေစု % (ကျန်တာ အရှုံးဘက်)", "Winner-side share % (rest to losers)")}</span>
                  <input aria-label="Cashback winner share percent" type="number" min={0} max={100} className={inputCls} value={cashbackWinShare} onChange={(e) => setCashbackWinShare(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "VIP Pro — ပြီးခဲ့တဲ့ ပွဲ အနည်းဆုံး (၇ ရက်အတွင်း)", "VIP Pro — min matches (7 days)")}</span>
                  <input aria-label="VIP Pro matches threshold" type="number" min={0} className={inputCls} value={vipProAt} onChange={(e) => setVipProAt(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "VIP Elite — ပြီးခဲ့တဲ့ ပွဲ အနည်းဆုံး (၇ ရက်အတွင်း)", "VIP Elite — min matches (7 days)")}</span>
                  <input aria-label="VIP Elite matches threshold" type="number" min={0} className={inputCls} value={vipEliteAt} onChange={(e) => setVipEliteAt(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "VIP Basic Fee နှုန်း %", "VIP Basic fee rate %")}</span>
                  <input aria-label="VIP Basic fee rate" type="number" min={0} max={100} className={inputCls} value={vipBasicRate} onChange={(e) => setVipBasicRate(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "VIP Pro Fee နှုန်း %", "VIP Pro fee rate %")}</span>
                  <input aria-label="VIP Pro fee rate" type="number" min={0} max={100} className={inputCls} value={vipProRate} onChange={(e) => setVipProRate(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "VIP Elite Fee နှုန်း %", "VIP Elite fee rate %")}</span>
                  <input aria-label="VIP Elite fee rate" type="number" min={0} max={100} className={inputCls} value={vipEliteRate} onChange={(e) => setVipEliteRate(e.target.value)} />
                </label>
              </div>
              <button type="button" className={`${btnPrimary} mt-2`} disabled={updMut.isPending}
                onClick={() => updMut.mutate({
                  cashback_percent: cashbackPct, cashback_winner_share_percent: cashbackWinShare,
                  vip_pro_matches: vipProAt, vip_elite_matches: vipEliteAt,
                  vip_basic_rate: vipBasicRate, vip_pro_rate: vipProRate, vip_elite_rate: vipEliteRate,
                })}>
                {L(lang, "Cashback + VIP သိမ်းမည် (confirmation လိုပါတယ်)", "Save Cashback + VIP (confirmation required)")}
              </button>
            </div>

            <div className={cardCls}>
              <p className="font-bold">🏦 {L(lang, "ငွေ စည်းမျဉ်း (လဲနှုန်း / ငွေထုတ် / ကန့်သတ်)", "Money rules (rate / withdrawal / limits)")}</p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "လဲနှုန်း — 1 coin = ? ကျပ်", "Rate — kyat per coin")}</span>
                  <input aria-label="Coin rate kyat" type="number" min={0} className={inputCls} value={rateKyat} onChange={(e) => setRateKyat(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "ငွေထုတ် ဖြတ်ခ %", "Withdraw fee %")}</span>
                  <input aria-label="Withdraw fee percent" type="number" min={0} max={100} className={inputCls} value={wdFeePct} onChange={(e) => setWdFeePct(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "ငွေထုတ် အနည်းဆုံး + အကောင့်ထဲ ချန်ထားရမည့် ပမာဏ (coins)", "Min withdrawal + amount that must stay in the account (coins)")}</span>
                  <input aria-label="Min withdrawal coins" type="number" min={0} className={inputCls} value={wdMin} onChange={(e) => setWdMin(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "တစ်နေ့ ငွေထုတ် အများဆုံး (coins)", "Daily withdrawal cap (coins)")}</span>
                  <input aria-label="Daily withdrawal cap" type="number" min={0} className={inputCls} value={wdDailyCap} onChange={(e) => setWdDailyCap(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "ငွေဖြည့် အနည်းဆုံး (coins)", "Min top-up (coins)")}</span>
                  <input aria-label="Min top-up coins" type="number" min={0} className={inputCls} value={topMin} onChange={(e) => setTopMin(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "ငွေဖြည့် အများဆုံး (coins)", "Max top-up (coins)")}</span>
                  <input aria-label="Max top-up coins" type="number" min={0} className={inputCls} value={topMax} onChange={(e) => setTopMax(e.target.value)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "Challenge အနည်းဆုံး လောင်းကြေး (coins)", "Min challenge stake (coins)")}</span>
                  <input aria-label="Min challenge stake coins" type="number" min={0} className={inputCls} value={chMinStake} onChange={(e) => setChMinStake(e.target.value)} />
                </label>
              </div>
              <button type="button" className={`${btnPrimary} mt-2`} disabled={updMut.isPending}
                onClick={() => updMut.mutate({
                  coin_rate_kyat: rateKyat, withdraw_fee_percent: wdFeePct,
                  withdraw_min_coins: wdMin, withdraw_max_coins_per_day: wdDailyCap,
                  topup_min_coins: topMin, topup_max_coins: topMax,
                  challenge_min_stake_coins: chMinStake,
                })}>
                {L(lang, "ငွေ စည်းမျဉ်း သိမ်းမည် (confirmation လိုပါတယ်)", "Save money rules (confirmation required)")}
              </button>
              <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "လဲနှုန်း 0 ဆိုရင် ငွေထုတ် ပိတ်ထားတယ်လို့ သတ်မှတ်ပါတယ်။ ပြောင်းလဲမှုက request အသစ်တွေအတွက်ပဲ — pending request တွေက တင်ထားတဲ့ နှုန်းအတိုင်း မပြောင်းပါ။", "Rate 0 closes withdrawals. Changes apply to new requests only — pending ones keep their snapshotted rate.")}</p>
            </div>

            {isOwnerUser && (
            <div className={cardCls}>
              <p className="font-bold">📱 {L(lang, "ငွေလက်ခံ နည်း (Player တွေ မြင်ရမည့် QR / ဖုန်း)", "Payment methods (QR / phone shown to players)")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "ဒါတွေ ထည့်ထားရင် Wallet မှာ player တွေ မြင်ရပြီး ငွေဖြည့်တိုင်း screenshot တင်ခိုင်းပါမယ်။ QR ပြောင်းတာက security confirmation လိုပါတယ်။", "When set, players see these in the Wallet and must upload a payment screenshot for every top-up. Changing a QR needs the security confirmation.")}</p>
              <div className="mt-2 grid gap-3">
                {([
                  { id: "kpay" as const, name: "KBZPay", phone: kpayPhone, setPhone: setKpayPhone, acctName: kpayName, setAcctName: setKpayName, qr: settings.kpay_qr },
                  { id: "wave" as const, name: "Wave Pay", phone: wavePhone, setPhone: setWavePhone, acctName: waveName, setAcctName: setWaveName, qr: settings.wave_qr },
                ]).map((m) => (
                  <div key={m.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                    <p className="font-bold">{m.name}</p>
                    <div className="mt-1.5 flex items-start gap-3">
                      {m.qr
                        ? <img src={m.qr} alt={`${m.name} QR code`} className="h-24 w-24 rounded-lg border border-[var(--border)] bg-white object-contain" />
                        : <div className="flex h-24 w-24 items-center justify-center rounded-lg border border-dashed border-[var(--border)] text-[11px] text-[var(--dim)]">QR မရှိသေး</div>}
                      <div className="grid flex-1 gap-1.5">
                        <input aria-label={`${m.name} phone`} inputMode="tel" className={inputCls} value={m.phone}
                          onChange={(e) => m.setPhone(e.target.value)} placeholder={L(lang, "ဖုန်းနံပါတ် (ငွေလက်ခံ)", "Phone number (receiving)")} />
                        <input aria-label={`${m.name} account name`} className={inputCls} value={m.acctName}
                          onChange={(e) => m.setAcctName(e.target.value)} placeholder={L(lang, "အကောင့် နာမည် (ငွေလက်ခံ — player တွေ မြင်ရမည်)", "Account name (receiving — shown to players)")} />
                        <div className="flex flex-wrap gap-1.5">
                          <label className={`${btnGhost} cursor-pointer`}>
                            {qrBusy === m.id ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "QR တင်/ပြောင်း", "Upload / change QR")}
                            <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={qrBusy !== ""}
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                e.target.value = "";
                                if (!f) return;
                                const verr = validateImageFile(f, lang);
                                if (verr) { setMsg(verr); return; }
                                setQrBusy(m.id);
                                qrMut.mutate({ method: m.id, file: f });
                              }} />
                          </label>
                          {m.qr && (
                            <button type="button" className={btnDanger} disabled={qrDelMut.isPending}
                              onClick={() => qrDelMut.mutate(m.id)}>
                              {L(lang, "QR ဖျက်", "Remove QR")}
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
                <button type="button" className={btnPrimary} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({ kpay_phone: kpayPhone, wave_phone: wavePhone, kpay_name: kpayName, wave_name: waveName })}>
                  {L(lang, "ဖုန်းနံပါတ် + အကောင့် နာမည်တွေ သိမ်းမည် (confirmation လိုပါတယ်)", "Save phone numbers + account names (confirmation required)")}
                </button>
              </div>
            </div>
            )}
          </div>
        )}

        {sec === "topups" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <div className="flex items-center gap-2">
                <p className="flex-1 font-bold">🧾 {L(lang, "Coin ဖြည့်ရန် တောင်းဆိုချက်များ", "Coin top-up requests")}</p>
                {([
                  { id: "pending" as const, label: L(lang, "စောင့်နေ", "Pending") },
                  { id: "all" as const, label: L(lang, "အားလုံး", "All") },
                ]).map((f) => (
                  <button key={f.id} type="button" onClick={() => setTopupFilter(f.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${topupFilter === f.id ? "bg-violet-500 text-white" : "bg-[var(--surface-alt)]"}`}>{f.label}</button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Duplicate screenshot ကို server က အလိုအလျောက် ငြင်းပါတယ်။ ၂၄ နာရီ ကျော် pending တွေ အလိုအလျောက် expired ဖြစ်ပြီး player ကို အကြောင်းကြားပါတယ်။ Telegram ဖွင့်ထားရင် Telegram ခလုတ်ကရော ဆုံးဖြတ်လို့ ရပါတယ်။", "Duplicate screenshots are auto-rejected server-side. Pending requests expire after 24h with a player notification. With Telegram on, you can also decide from the Telegram buttons.")}
              </p>
              <div className="mt-2 grid gap-2">
                {(purchaseReqs.data?.requests ?? [])
                  .filter((r) => topupFilter === "all" || r.status === "pending")
                  .map((r) => (
                    <div key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <div className="flex items-start gap-2.5">
                        {r.proof_url ? (
                          <button type="button" onClick={() => setZoomProof(privBlobUrl(r.proof_url))} aria-label="View payment proof">
                            <img src={privBlobUrl(r.proof_url)} alt="Payment proof" className="h-14 w-14 rounded-lg border border-[var(--border)] object-cover" />
                          </button>
                        ) : (
                          <span className="flex h-14 w-14 items-center justify-center rounded-lg border border-dashed border-[var(--border)] text-[10px] text-[var(--dim)]">{L(lang, "proof မပါ", "no proof")}</span>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="font-bold">🪙 {r.coins.toLocaleString()} — {r.player_name}</p>
                          {r.sender_name && (
                            <p className="text-[12px]">👤 {L(lang, "ငွေလွှဲသူ", "Sender")}: <b className="text-[#f3d27a]">{r.sender_name}</b> <span className="text-[10px] text-[var(--dim)]">{L(lang, "(ငွေလွှဲနဲ့ တိုက်စစ်ရန်)", "(match against the transfer)")}</span></p>
                          )}
                          <p className="text-[11px] text-[var(--dim)]">{r.label} • {fmtAgo(r.created_at, lang)} • {fmtDate(r.created_at)}</p>
                          <div className="mt-0.5"><StatusChip status={r.status} /></div>
                          {r.status !== "pending" && (
                            <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                              {r.decided_by ? `${L(lang, "ဆုံးဖြတ်", "By")}: ${r.decided_by} • ` : ""}{r.decided_at ? fmtDate(r.decided_at) : ""}
                            </p>
                          )}
                          {r.reject_reason && <p className="mt-0.5 text-[11px] text-[#fb7185]">💬 {r.reject_reason}</p>}
                        </div>
                      </div>
                      {r.status === "pending" && (
                        <div className="mt-2 grid gap-1.5">
                          <input aria-label="Reject reason" {...FIELDS.decidePurchase.reason} className={inputCls} value={purReason[r.id] ?? ""}
                            onChange={(e) => setPurReason({ ...purReason, [r.id]: e.target.value })}
                            placeholder={L(lang, "ငြင်းရင် အကြောင်းရင်း (player မြင်ရမည်)", "Rejection reason (player sees it)")} />
                          <div className="flex gap-1.5">
                            <button type="button" className={btnPrimary} disabled={decidePurchaseMut.isPending}
                              onClick={() => decidePurchaseMut.mutate({ id: r.id, decision: "approve" })}>
                              ✅ {L(lang, "အတည်ပြု + Coin ထည့်", "Approve + credit")}
                            </button>
                            <button type="button" className={btnDanger} disabled={decidePurchaseMut.isPending}
                              onClick={() => decidePurchaseMut.mutate({ id: r.id, decision: "reject" })}>
                              ❌ {L(lang, "ငြင်းပယ်", "Reject")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                {(purchaseReqs.data?.requests ?? []).filter((r) => topupFilter === "all" || r.status === "pending").length === 0 && (
                  <p className="text-[var(--dim)]">{L(lang, "တောင်းဆိုချက် မရှိပါ", "No requests")}</p>
                )}
              </div>
            </div>
            {zoomProof && (
              <div className="fade-enter fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" onClick={() => setZoomProof("")}>
                <img src={zoomProof} alt="Payment proof full size" className="pop-enter max-h-[85vh] max-w-full rounded-xl object-contain" />
                <button type="button" className={`${btnGhost} absolute right-4 top-4`} onClick={() => setZoomProof("")}>✕</button>
              </div>
            )}
          </div>
        )}

        {sec === "withdrawals" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <div className="flex items-center gap-2">
                <p className="flex-1 font-bold">💸 {L(lang, "ငွေထုတ် တောင်းဆိုချက်များ", "Withdrawal requests")}</p>
                {([
                  { id: "pending" as const, label: L(lang, "စောင့်နေ", "Pending") },
                  { id: "all" as const, label: L(lang, "အားလုံး", "All") },
                ]).map((f) => (
                  <button key={f.id} type="button" onClick={() => setWdFilter(f.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${wdFilter === f.id ? "bg-violet-500 text-white" : "bg-[var(--surface-alt)]"}`}>{f.label}</button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Coin ကို တင်စဉ်ကတည်းက နုတ်ထားပြီးသားပါ။ Player ကို ပြင်ပက ငွေလွှဲပြီးမှ 'ပေးပြီ' နှိပ်ပါ။ ငြင်း/expired ဆိုရင် coin အလိုအလျောက် ပြန်ထည့်ပါတယ်။", "Coins were already deducted at request time. Pay the player externally first, then tap 'Mark paid'. On reject/expiry the coins refund automatically.")}
              </p>
              {/* Batch 27 (Job 4): all-time paid totals split by method */}
              <div className="mt-2 grid grid-cols-2 gap-2">
                <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                  <p className="text-[11px] text-[var(--dim)]">KBZPay — {L(lang, "ထုတ်ပေးပြီး စုစုပေါင်း", "Total paid out")}</p>
                  <p className="font-black text-emerald-300">{(admin.data?.payout_split.kpay.total_kyat ?? 0).toLocaleString()} Ks</p>
                  <p className="text-[11px] text-[var(--dim)]">{admin.data?.payout_split.kpay.count ?? 0} {L(lang, "ခု", "payments")}</p>
                </div>
                <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                  <p className="text-[11px] text-[var(--dim)]">Wave Pay — {L(lang, "ထုတ်ပေးပြီး စုစုပေါင်း", "Total paid out")}</p>
                  <p className="font-black text-emerald-300">{(admin.data?.payout_split.wave.total_kyat ?? 0).toLocaleString()} Ks</p>
                  <p className="text-[11px] text-[var(--dim)]">{admin.data?.payout_split.wave.count ?? 0} {L(lang, "ခု", "payments")}</p>
                </div>
              </div>
              <div className="mt-2 grid gap-2">
                {(withdrawReqs.data?.requests ?? [])
                  .filter((r) => wdFilter === "all" || r.status === "pending")
                  .map((r) => (
                    <div key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="flex-1 font-bold">{r.player_name} — <span className="text-emerald-300">{r.net_kyat.toLocaleString()} Ks</span></p>
                        <StatusChip status={r.status} />
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                        🪙 {r.coins.toLocaleString()} × {r.rate_kyat} = {r.gross_kyat.toLocaleString()} Ks • {L(lang, "ဖြတ်ခ", "Fee")} {r.fee_percent}% = {r.fee_kyat.toLocaleString()} Ks • {r.txn_code} • {fmtAgo(r.created_at, lang)}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1.5 text-[12px]">
                        {r.method === "kpay" ? "KBZPay" : "Wave Pay"}: <span className="font-bold">{r.payout_phone}</span>
                        <CopyBtn value={r.payout_phone} label={L(lang, "ကူး", "Copy")} />
                      </p>
                      <p className="mt-0.5 text-[12px]">
                        👤 {L(lang, "အကောင့် နာမည်", "Account name")}: <span className="font-bold">{r.payout_account_name || "—"}</span>
                      </p>
                      {r.status !== "pending" && (
                        <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                          {r.decided_by ? `${L(lang, "ဆုံးဖြတ်", "By")}: ${r.decided_by} • ` : ""}{r.decided_at ? fmtDate(r.decided_at) : ""}
                        </p>
                      )}
                      {r.reason && <p className="mt-0.5 text-[11px] text-[#fb7185]">💬 {r.reason}</p>}
                      {r.status === "pending" && (
                        <div className="mt-2 grid gap-1.5">
                          <input aria-label="Reject reason" {...FIELDS.decideWithdraw.reason} className={inputCls} value={wdReason[r.id] ?? ""}
                            onChange={(e) => setWdReason({ ...wdReason, [r.id]: e.target.value })}
                            placeholder={L(lang, "ငြင်းရင် အကြောင်းရင်း (player မြင်ရမည်)", "Rejection reason (player sees it)")} />
                          <div className="flex gap-1.5">
                            <button type="button" className={btnPrimary} disabled={decideWithdrawMut.isPending}
                              onClick={() => decideWithdrawMut.mutate({ id: r.id, decision: "paid" })}>
                              💸 {L(lang, "ငွေလွှဲပြီး — Paid မှတ်", "Paid — mark done")}
                            </button>
                            <button type="button" className={btnDanger} disabled={decideWithdrawMut.isPending}
                              onClick={() => decideWithdrawMut.mutate({ id: r.id, decision: "reject" })}>
                              ❌ {L(lang, "ငြင်း + Coin ပြန်အမ်း", "Reject + refund")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                {(withdrawReqs.data?.requests ?? []).filter((r) => wdFilter === "all" || r.status === "pending").length === 0 && (
                  <p className="text-[var(--dim)]">{L(lang, "တောင်းဆိုချက် မရှိပါ", "No requests")}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {sec === "diamond" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <p className="font-bold">💎 {L(lang, "Diamond Packages (ဈေးနှုန်း)", "Diamond packages")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Package တွေကို ဒီမှာ ထည့်/ပြင်/ဖျက် လို့ရသလို Telegram admin chat မှာ /diamond, /diamond_price <id> <coins>, /diamond_toggle <id> လို့လည်း ပြင်နိုင်ပါတယ်။ ဈေးနှုန်းက coin နဲ့ပါ။", "Add/edit/delete packages here, or from the Telegram admin chat: /diamond, /diamond_price <id> <coins>, /diamond_toggle <id>. Prices are in coins.")}
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "Package အမည်", "Package name")}</span>
                  <input aria-label="Package name" {...FIELDS.saveDiamondPackage.name} className={inputCls} value={pkgName} onChange={(e) => setPkgName(e.target.value)} placeholder="e.g. Weekly Diamond Pass" />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">💎 Diamonds</span>
                  <input aria-label="Diamonds" {...FIELDS.saveDiamondPackage.diamonds} className={inputCls} value={pkgDiamonds || ""} onChange={(e) => setPkgDiamonds(Number(e.target.value) || 0)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "Bonus စာသား", "Bonus text")}</span>
                  <input aria-label="Bonus text" {...FIELDS.saveDiamondPackage.bonus_text} className={inputCls} value={pkgBonus} onChange={(e) => setPkgBonus(e.target.value)} placeholder="e.g. +20 bonus" />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "ဈေး (coins)", "Price (coins)")}</span>
                  <input aria-label="Price coins" {...FIELDS.saveDiamondPackage.price_coins} className={inputCls} value={pkgPrice || ""} onChange={(e) => setPkgPrice(Number(e.target.value) || 0)} />
                </label>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "အစဉ် (sort)", "Sort order")}</span>
                  <input aria-label="Sort" {...FIELDS.saveDiamondPackage.sort} className={inputCls} value={pkgSort || ""} onChange={(e) => setPkgSort(Number(e.target.value) || 0)} />
                </label>
                <label className="flex items-end gap-2 pb-2">
                  <input type="checkbox" checked={pkgEnabled} onChange={(e) => setPkgEnabled(e.target.checked)} />
                  <span>{L(lang, "ဖွင့်ထားမည် (ရောင်းမည်)", "Enabled (on sale)")}</span>
                </label>
              </div>
              <div className="mt-2 flex gap-2">
                <button type="button" className={btnPrimary} disabled={!pkgName.trim() || pkgDiamonds < 1 || savePkgMut.isPending}
                  onClick={() => savePkgMut.mutate()}>
                  {pkgEditId ? L(lang, "ပြင်ပြီး သိမ်းမည်", "Save changes") : L(lang, "Package အသစ် ထည့်မည်", "Add package")}
                </button>
                {pkgEditId > 0 && (
                  <button type="button" className={btnGhost} onClick={() => { setPkgEditId(0); setPkgName(""); setPkgBonus(""); }}>
                    {L(lang, "မပြင်တော့ပါ", "Cancel edit")}
                  </button>
                )}
              </div>
              <div className="mt-3 grid gap-2">
                {(diamondAdmin.data?.packages ?? []).map((pk) => (
                  <div key={pk.id} className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                    <p className="flex-1 font-bold">#{pk.id} 💎 {pk.diamonds.toLocaleString()} <span className="font-normal">{pk.name}</span>
                      <span className="block text-[11px] font-normal text-[var(--dim)]">🪙 {pk.price_coins.toLocaleString()} coins{pk.bonus_text ? ` • ${pk.bonus_text}` : ""} • sort {pk.sort}</span>
                    </p>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${pk.enabled ? "bg-emerald-500/20 text-emerald-300" : "bg-slate-500/25 text-slate-300"}`}>
                      {pk.enabled ? L(lang, "ဖွင့်ထား", "ON") : L(lang, "ပိတ်ထား", "OFF")}
                    </span>
                    <button type="button" className={btnGhost}
                      onClick={() => { setPkgEditId(pk.id); setPkgName(pk.name); setPkgDiamonds(pk.diamonds); setPkgBonus(pk.bonus_text); setPkgPrice(pk.price_coins); setPkgSort(pk.sort); setPkgEnabled(pk.enabled); }}>
                      ✏️ {L(lang, "ပြင်", "Edit")}
                    </button>
                    <button type="button" className={btnDanger} disabled={deletePkgMut.isPending} onClick={() => deletePkgMut.mutate(pk.id)}>
                      🗑️ {L(lang, "ဖျက်", "Delete")}
                    </button>
                  </div>
                ))}
                {(diamondAdmin.data?.packages ?? []).length === 0 && (
                  <p className="text-[var(--dim)]">{L(lang, "Package မရှိသေးပါ — အပေါ်မှာ အရင် ထည့်ပါ။", "No packages yet — add the first one above.")}</p>
                )}
              </div>
            </div>

            <div className={cardCls}>
              <div className="flex items-center gap-2">
                <p className="flex-1 font-bold">🧾 {L(lang, "Diamond Orders", "Diamond orders")}</p>
                {([
                  { id: "pending" as const, label: L(lang, "စောင့်နေ", "Pending") },
                  { id: "all" as const, label: L(lang, "အားလုံး", "All") },
                ]).map((f) => (
                  <button key={f.id} type="button" onClick={() => setDiaFilter(f.id)}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${diaFilter === f.id ? "bg-violet-500 text-white" : "bg-[var(--surface-alt)]"}`}>{f.label}</button>
                ))}
              </div>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Coin ကို မှာစဉ်ကတည်းက ဖြတ်ထားပြီးသားပါ။ Diamond ကို player ရဲ့ MLBB ID ထဲ ကိုယ်တိုင် ပို့ပြီးမှ 'Fulfill' နှိပ်ပါ။ ငြင်းရင် coin အလိုအလျောက် ပြန်ထည့်ပါတယ်။ Telegram ကလည်း ဆုံးဖြတ်နိုင်ပါတယ်။", "Coins were deducted at order time. Deliver the diamonds to the player's MLBB ID first, then tap 'Fulfill'. Rejection refunds automatically. Telegram buttons work too.")}
              </p>
              <div className="mt-2 grid gap-2">
                {(diamondAdmin.data?.orders ?? [])
                  .filter((o) => diaFilter === "all" || o.status === "pending")
                  .map((o) => (
                    <div key={o.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="flex-1 font-bold">{o.player_name} — <span className="text-sky-300">💎 {o.diamonds.toLocaleString()}</span></p>
                        <StatusChip status={o.status} />
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                        {o.package_name} • 🪙 {o.price_coins.toLocaleString()} coins • {o.txn_code} • {fmtAgo(o.created_at, lang)}
                      </p>
                      <p className="mt-0.5 flex items-center gap-1.5 text-[12px]">
                        MLBB ID: <span className="font-bold">{o.player_mlbb_id || "—"}</span>
                        <CopyBtn value={o.player_mlbb_id} label="MLBB ID" />
                        Server: <span className="font-bold">{o.player_server_id || "—"}</span>
                        <CopyBtn value={o.player_server_id} label="Server ID" />
                      </p>
                      {o.status !== "pending" && (
                        <p className="mt-0.5 text-[11px] text-[var(--dim)]">
                          {o.decided_by ? `${L(lang, "ဆုံးဖြတ်", "By")}: ${o.decided_by} • ` : ""}{o.decided_at ? fmtDate(o.decided_at) : ""}
                        </p>
                      )}
                      {o.reject_reason && <p className="mt-0.5 text-[11px] text-[#fb7185]">💬 {o.reject_reason}</p>}
                      {o.status === "pending" && (
                        <div className="mt-2 grid gap-1.5">
                          <input aria-label="Reject reason" {...FIELDS.decideDiamondOrder.reason} className={inputCls} value={diaReason[o.id] ?? ""}
                            onChange={(e) => setDiaReason({ ...diaReason, [o.id]: e.target.value })}
                            placeholder={L(lang, "ငြင်းရင် အကြောင်းရင်း (player မြင်ရမည်)", "Rejection reason (player sees it)")} />
                          <div className="flex gap-1.5">
                            <button type="button" className={btnPrimary} disabled={decideDiamondMut.isPending}
                              onClick={() => decideDiamondMut.mutate({ id: o.id, decision: "fulfill" })}>
                              💎 {L(lang, "ပို့ပြီး — Fulfill", "Delivered — fulfill")}
                            </button>
                            <button type="button" className={btnDanger} disabled={decideDiamondMut.isPending}
                              onClick={() => decideDiamondMut.mutate({ id: o.id, decision: "reject" })}>
                              ❌ {L(lang, "ငြင်း + Coin ပြန်အမ်း", "Reject + refund")}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                {(diamondAdmin.data?.orders ?? []).filter((o) => diaFilter === "all" || o.status === "pending").length === 0 && (
                  <p className="text-[var(--dim)]">{L(lang, "Order မရှိပါ", "No orders")}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {sec === "tournaments" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <p className="font-bold">🏆 {L(lang, "Tournament ဆောက်ရန်", "Create tournament")}</p>
              <div className="mt-2 grid gap-2">
                <input aria-label="Tournament name" {...FIELDS.createTournament.name} className={inputCls} value={tName} onChange={(e) => setTName(e.target.value)} placeholder={L(lang, "အမည်", "Name")} />
                <div className="grid grid-cols-3 gap-2">
                  <input aria-label="Prize pool" {...FIELDS.createTournament.prize} className={inputCls} value={tPrize} onChange={(e) => setTPrize(Number(e.target.value))} placeholder="Prize" />
                  <ThemedSelect label="Team size" value={tSize} onChange={(v) => setTSize(Number(v))} options={sizeOptions()} />
                  <ThemedSelect label="Entry type" value={tType} onChange={(v) => setTType(v as "solo" | "team")}
                    options={[
                      { value: "solo", label: "Solo", icon: "👤" },
                      { value: "team", label: "Team", icon: "👥" },
                    ]} />
                </div>
                <label className="block">
                  <span className="text-[var(--dim)]">{L(lang, "ဝင်ကြေး (coin) — 0 ဆိုရင် အခမဲ့", "Entry fee (coins) — 0 = free")}</span>
                  <input aria-label="Tournament entry fee" type="number" min={0} className={inputCls} value={tFee} onChange={(e) => setTFee(Number(e.target.value))} placeholder="0" />
                </label>
                <div className="flex items-center gap-2">
                  <input aria-label="Start time" type="datetime-local" className={inputCls} value={tStart} onChange={(e) => setTStart(e.target.value)} />
                  <ThemedSelect label="Banner" className="min-w-0 flex-1" value={tBanner} onChange={(v) => setTBanner(Number(v))}
                    options={HEROES.map((hero, i) => ({ value: i, label: `Banner: ${hero.name}` }))} />
                </div>
                {settings.fixed_rules.classic_4_5.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    <span className="text-[var(--dim)]">{L(lang, "စည်းကမ်း ရွေးရန် (Classic 4–5 list):", "Preset rules (classic 4–5 list):")}</span>
                    {settings.fixed_rules.classic_4_5.map((r) => {
                      const on = tPresets.includes(r);
                      return (
                        <button key={r} type="button" aria-pressed={on}
                          onClick={() => setTPresets((prev) => (on ? prev.filter((x) => x !== r) : [...prev, r]))}
                          className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${on ? "bg-[#e9c767] text-[#03222e]" : "border border-[var(--border)] bg-[var(--surface-alt)] text-[var(--dim)]"}`}>
                          {on ? "✓ " : ""}{r}
                        </button>
                      );
                    })}
                  </div>
                )}
                <input aria-label="Tournament rules" className={inputCls} value={tRules} onChange={(e) => setTRules(e.target.value)} placeholder={L(lang, "Rules (ထပ်ထည့်ချင်ရင် ဒီမှာရေး)", "Rules (extra free text)")} />
                <button type="button" className={btnPrimary} disabled={!tName || !tStart || tourMut.isPending} onClick={() => tourMut.mutate()}>
                  {L(lang, "ပြိုင်ပွဲ ဖန်တီးမည်", "Create tournament")}
                </button>
              </div>
              <div className="mt-3 grid gap-2">
                {(tours.data?.tournaments ?? []).map((t) => (
                  <div key={t.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <div className="flex items-center gap-2">
                      <p className="flex-1 font-bold">{t.name}</p>
                      <span className="text-[11px] text-[var(--dim)]">{t.status} • {t.entries.length} entries</span>
                      {t.status === "open" && (
                        <button type="button" className={btnGhost} onClick={() => bracketMut.mutate(t.id)}>{L(lang, "Bracket ဆောက်", "Generate bracket")}</button>
                      )}
                      <button type="button" className={btnDanger} aria-expanded={tourDelId === t.id}
                        onClick={() => { setTourDelId(tourDelId === t.id ? 0 : t.id); setTourDelRefund(false); }}>
                        🗑️ {L(lang, "ဖျက်မည်", "Delete")}
                      </button>
                    </div>
                    {tourDelId === t.id && (
                      <div className="pop-enter mt-2 grid gap-1.5 rounded-lg bg-black/20 p-2">
                        <p className="text-[12px] font-bold text-rose-200">⚠️ {L(lang, `"${t.name}" ကို အပြီးတိုင် ဖျက်မှာ သေချာပါသလား? ဝင်ထားသူ ${t.entries.length} ယောက် နဲ့ bracket အကုန် ပျက်ပါမယ်။`, `Permanently delete "${t.name}"? Its ${t.entries.length} entries and the whole bracket will be removed.`)}</p>
                        {t.entry_fee_coins > 0 && (
                          <label className="flex items-center gap-2 text-[12px]">
                            <input type="checkbox" checked={tourDelRefund} onChange={(e) => setTourDelRefund(e.target.checked)} />
                            {L(lang, `ဝင်ကြေး ပြန်ပေးမည် — ဝင်ထားသူတွေ ပေးခဲ့တဲ့ 🪙 ${t.entries.reduce((s, e) => s + (e.payment_type === "coins" ? e.paid_amount : 0), 0)} coin / ⭐ ${t.entries.reduce((s, e) => s + (e.payment_type === "points" ? e.paid_amount : 0), 0)} Point ကို သူတို့ ပေးခဲ့တဲ့ currency အတိုင်း ပြန်ပေးပါမယ်`, `Refund entry fees — entrants get back the 🪙 ${t.entries.reduce((s, e) => s + (e.payment_type === "coins" ? e.paid_amount : 0), 0)} coins / ⭐ ${t.entries.reduce((s, e) => s + (e.payment_type === "points" ? e.paid_amount : 0), 0)} Points they paid, in the same currency`)}
                          </label>
                        )}
                        <p className="text-[11px] text-[var(--dim)]">{L(lang, "အပေါ်က security confirmation ဖွင့်ထားဖို့ လိုပါတယ် (PIN ပါ လိုပါတယ်)။", "The security confirmation above must be on (plus your PIN).")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          <button type="button" className={btnDanger} disabled={tourDelMut.isPending}
                            onClick={() => tourDelMut.mutate({ id: t.id, refund: tourDelRefund })}>
                            ✔️ {tourDelRefund ? L(lang, "အတည်ပြု ဖျက်မည် — ဝင်ကြေး ပြန်ပေးပြီး", "Confirm delete — with refund") : L(lang, "အတည်ပြု ဖျက်မည် — ဝင်ကြေး ပြန်မပေးဘဲ", "Confirm delete — NO refund")}
                          </button>
                          <button type="button" className={btnGhost} onClick={() => setTourDelId(0)}>
                            {L(lang, "မဖျက်တော့ပါ", "Keep it")}
                          </button>
                        </div>
                      </div>
                    )}
                    {t.bracket.length > 0 && (
                      <div className="mt-1.5 grid gap-1">
                        {t.bracket.map((b) => (
                          <div key={b.id} className="flex flex-wrap items-center gap-1.5 text-[12px]">
                            <span className="text-[var(--dim)]">R{b.round}:</span>
                            <span className={b.winner === b.label_a ? "font-bold text-emerald-300" : ""}>{b.label_a}</span>
                            <span className="text-[var(--dim)]">vs</span>
                            <span className={b.winner === b.label_b ? "font-bold text-emerald-300" : ""}>{b.label_b}</span>
                            {!b.winner && b.label_b && b.label_a !== "TBD" && (
                              <>
                                <button type="button" className={btnGhost} onClick={() => bracketWinMut.mutate({ bid: b.id, winner: b.label_a })}>{b.label_a} {L(lang, "နိုင်", "wins")}</button>
                                <button type="button" className={btnGhost} onClick={() => bracketWinMut.mutate({ bid: b.id, winner: b.label_b })}>{b.label_b} {L(lang, "နိုင်", "wins")}</button>
                              </>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {sec === "players" && (
          <div className="mt-3 grid gap-3">
            {me?.role === "owner" && (
              <div className={cardCls}>
                <p className="font-bold">👥 Staff Grants (Gmail)</p>
                <p className="mt-1 text-[11px] text-[var(--dim)]">
                  {L(lang, "Gmail နဲ့ staff အဆင့် ပေးရန် — အဲ့လူ Google နဲ့ ဝင်လာရင် သူ့အဆင့် အလိုအလျောက် ရပါမယ်။ Owner အဆင့် ပေးလို့ မရပါ။ လုပ်ဆောင်ချက်တိုင်းမှာ အပေါ်က security confirmation လိုပါတယ်။", "Grant a staff role by Gmail — when that person signs in with Google they receive the role automatically. The Owner role can never be granted. Every change needs the security confirmation above.")}
                </p>
                <div className="mt-2 grid gap-2">
                  {(admin.data?.staff_grants ?? []).map((g) => (
                    <div key={g.email} className="flex flex-wrap items-center gap-2 rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="min-w-0 flex-1 truncate font-bold">{g.email}</p>
                      <span className="rounded-full bg-violet-500/25 px-2 py-0.5 text-[10px] font-bold text-violet-100">
                        {g.role === "admin" ? "Admin" : g.role === "moderator" ? "Moderator" : "Support"}
                      </span>
                      <span className="text-[11px] text-[var(--dim)]">{g.granted_by}{g.created_at ? ` • ${fmtDate(g.created_at)}` : ""}</span>
                      <button type="button" className={btnDanger} disabled={staffGrantMut.isPending}
                        onClick={() => staffGrantMut.mutate({ mode: "revoke", email: g.email })}>
                        {L(lang, "ရုပ်သိမ်း", "Revoke")}
                      </button>
                    </div>
                  ))}
                  {(admin.data?.staff_grants ?? []).length === 0 && (
                    <p className="text-[var(--dim)]">{L(lang, "Grant မရှိသေးပါ", "No grants yet")}</p>
                  )}
                  <div className="flex flex-wrap items-center gap-2">
                    <input aria-label="Staff grant Gmail" {...FIELDS.staffGrantAction.email} className={`${inputCls} min-w-0 flex-1`} value={grantEmail}
                      onChange={(e) => setGrantEmail(e.target.value)} placeholder={L(lang, "Gmail လိပ်စာ ထည့်ပါ", "Enter a Gmail address")} />
                    <ThemedSelect label="Staff grant role" className="w-36 shrink-0" value={grantRole}
                      onChange={(v) => setGrantRole(v as "admin" | "moderator" | "support")}
                      options={[
                        { value: "admin", label: "Admin" },
                        { value: "moderator", label: "Moderator" },
                        { value: "support", label: "Support" },
                      ]} />
                    <button type="button" className={btnPrimary} disabled={!grantEmail.trim() || staffGrantMut.isPending}
                      onClick={() => staffGrantMut.mutate({ mode: "add", email: grantEmail.trim(), role: grantRole })}>
                      {L(lang, "Grant ထည့်မည်", "Add Grant")}
                    </button>
                  </div>
                </div>
              </div>
            )}
            {(admin.data?.duplicate_pairs ?? []).length > 0 && (
              <div className={`${cardCls} border-[#fbbf24]/50`}>
                <p className="font-bold">⚠️ {L(lang, "MLBB ID တူညီသော အကောင့်များ (Duplicate MLBB ID pairs)", "Duplicate MLBB ID pairs")}</p>
                <p className="mt-1 text-[11px] text-[var(--dim)]">
                  {L(lang, "အောက်ပါ MLBB ID + Server ID တူညီသော အကောင့်များသည် အရင်က ဖွင့်ထားသော အကောင့်ဟောင်းများ ဖြစ်ပါသည် — Owner က ကိုယ်တိုင် စစ်ဆေးပြီး ဆုံးဖြတ်ရန် အတွက်သာ ဖြစ်ပါသည်။", "These are legacy accounts holding the same MLBB ID + Server ID — listed for the Owner to review and resolve manually.")}
                </p>
                <div className="mt-2 grid gap-2">
                  {admin.data!.duplicate_pairs.map((pair) => (
                    <div key={`${pair.mlbb_id}-${pair.server_id}`} className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="font-bold">MLBB {pair.mlbb_id} • Server {pair.server_id}</p>
                      <div className="mt-1 grid gap-0.5">
                        {pair.players.map((pl) => (
                          <p key={pl.id} className="text-[11px] text-[var(--dim)]">
                            #{pl.id} — {pl.name}{pl.game_name ? ` (${pl.game_name})` : ""}
                          </p>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {(admin.data?.suspicious_players ?? []).length > 0 && (
              <div className={`${cardCls} border-[#fb7185]/50`}>
                <p className="font-bold">🕵️ {L(lang, "သံသယရှိသော အကောင့်များ (multi-account detection)", "Suspicious accounts (multi-account detection)")}</p>
                <div className="mt-2 grid gap-2">
                  {admin.data!.suspicious_players.map((sp) => (
                    <div key={sp.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="font-bold">{sp.name} <span className="text-[11px] text-[#fb7185]">({sp.status} • {sp.role})</span></p>
                      {sp.suspicious_reason && <p className="text-[11px] text-[#fb7185]">{sp.suspicious_reason}</p>}
                      <p className="text-[11px] text-[var(--dim)]">MLBB {sp.mlbb_id || "—"} • Server {sp.server_id || "—"} • 🪙 {sp.balance}</p>
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: sp.id, action: "clear_suspicious" })}>{L(lang, "ပြဿနာ မရှိပါ — ရှင်းမည်", "Not an issue — clear")}</button>
                        <button type="button" className={btnDanger} onClick={() => playerMut.mutate({ pid: sp.id, action: "warn" })}>{L(lang, "သတိပေး", "Warn")}</button>
                        <button type="button" className={btnDanger} onClick={() => playerMut.mutate({ pid: sp.id, action: "temp_ban" })}>{L(lang, "ယာယီ ပိတ် (၇ ရက်)", "Temp ban (7d)")}</button>
                        <button type="button" className={btnDanger} onClick={() => playerMut.mutate({ pid: sp.id, action: "perm_ban" })}>{L(lang, "အပြီးတိုင် ပိတ်", "Perm ban")}</button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className={cardCls}>
              <p className="font-bold">👥 {L(lang, "Players စီမံရန် (ban / coins / role / သံသယ)", "Manage players (ban / coins / role / suspicion)")}</p>
              {/* Batch 21 (C): search-first — before a search, ONLY the
                  search box + hint render (no player list at all). */}
              <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); setSelectedPlayerId(null); setPlayerSearchQ(playerQuery.trim()); }}>
                <input aria-label="Search players" className={`${inputCls} min-w-0 flex-1`} value={playerQuery}
                  onChange={(e) => setPlayerQuery(e.target.value)}
                  placeholder={L(lang, "ID / username / MLBB ID နဲ့ ရှာပါ", "Search by ID / username / MLBB ID")} />
                <button type="submit" className={`${btnPrimary} shrink-0`} disabled={!playerQuery.trim() || playerSearch.isFetching}>
                  {L(lang, "ရှာမည်", "Search")}
                </button>
              </form>
              {playerSearchQ.trim().length === 0 ? (
                <p className="mt-2 text-[11px] text-[var(--dim)]">{L(lang, "ID / username / MLBB ID နဲ့ ရှာပါ", "Search by player ID, username, or MLBB ID")}</p>
              ) : playerSearch.isPending ? (
                <p className="mt-2 text-[var(--dim)]">…</p>
              ) : (
                <div className="mt-2 grid gap-2">
                  {searchedPlayers.length === 0 && (
                    <p className="text-[var(--dim)]">{L(lang, "မတွေ့ပါ", "No players found")}</p>
                  )}
                  {searchedPlayers.map((p) => (
                    <button key={p.id} type="button" className={`rounded-xl p-3 text-left ${selectedPlayerId === p.id ? "border border-[#e9c767] bg-[var(--surface-alt)]" : "bg-[var(--surface-alt)]"}`}
                      onClick={() => setSelectedPlayerId(p.id)}>
                      <span className="block truncate font-bold">
                        {p.name} {p.suspicious && <span title="Suspicious">🚩</span>}
                        <span className="ml-1 text-[11px] font-normal text-[var(--dim)]">#{p.id}</span>
                      </span>
                      <span className="mt-0.5 block text-[11px] text-[var(--dim)]">
                        {p.role} • 🪙 {p.balance} • {p.status} • MLBB {p.mlbb_id || "—"}
                      </span>
                    </button>
                  ))}
                </div>
              )}
              {selectedPlayer && (
                <div className="mt-3 rounded-xl border border-[#caa12f66] bg-[var(--surface-alt)] p-3">
                  <p className="font-bold">
                    {selectedPlayer.name} <span className="text-[11px] font-normal text-[var(--dim)]">#{selectedPlayer.id}</span>
                    {selectedPlayer.suspicious && <span title="Suspicious"> 🚩</span>}
                  </p>
                  <div className="mt-1.5 grid gap-1 text-[12px]">
                    <p><span className="text-[var(--dim)]">IGN:</span> {selectedPlayer.game_name || "—"}</p>
                    <p><span className="text-[var(--dim)]">MLBB ID:</span> {selectedPlayer.mlbb_id || "—"} <span className="text-[var(--dim)]">• Server:</span> {selectedPlayer.server_id || "—"}</p>
                    <p><span className="text-[var(--dim)]">Role:</span> {selectedPlayer.role} <span className="text-[var(--dim)]">• Rank:</span> {selectedPlayer.rank} <span className="text-[var(--dim)]">• Status:</span> {selectedPlayer.status}</p>
                    <p><span className="text-[var(--dim)]">W/L:</span> {selectedPlayer.wins}/{selectedPlayer.losses}</p>
                    <p><span className="text-[var(--dim)]">{L(lang, "Coin:", "Coins:")}</span> 🪙 {selectedPlayer.balance} <span className="text-[var(--dim)]">• Locked:</span> 🔒 {selectedPlayer.locked_coins}{selectedPlayer.held_coins > 0 && <><span className="text-[var(--dim)]"> • Held:</span> ⏸️ {selectedPlayer.held_coins}</>}</p>
                    <p><span className="text-[var(--dim)]">{L(lang, "စတင်ရက်:", "Joined:")}</span> {fmtDate(selectedPlayer.created_at)}</p>
                    <p><span className="text-[var(--dim)]">Referrer:</span> {selectedPlayer.referred_by_id ? `#${selectedPlayer.referred_by_id}` : "—"}</p>
                    <p><span className="text-[var(--dim)]">{L(lang, "Point:", "Points:")}</span> ⭐ {selectedPlayer.points}</p>
                    {/* Batch 32: account links + push status from the lookup. */}
                    <p><span className="text-[var(--dim)]">📧 Gmail:</span> {selectedPlayer.email || "—"} {selectedPlayer.has_google ? <span className="text-emerald-300">✓ Google ချိတ်</span> : <span className="text-[var(--dim)]">Google မချိတ်</span>}</p>
                    <p><span className="text-[var(--dim)]">🔢 Admin PIN:</span> {selectedPlayer.pin_set ? L(lang, "သတ်မှတ်ထား", "Set") : L(lang, "မသတ်မှတ်ရသေး", "Not set")}</p>
                    <p><span className="text-[var(--dim)]">📲 Phone Noti:</span> {lookupDetail ? (lookupDetail.push_count > 0 ? <span className="text-emerald-300">{L(lang, "ဖွင့်ထား", "On")} ({lookupDetail.push_count})</span> : <span className="text-rose-300">{L(lang, "မဖွင့်ထား", "Off")}</span>) : "…"}</p>
                    <p><span className="text-[var(--dim)]">{L(lang, "နောက်ဆုံး ဝင်ချိန်:", "Last seen:")}</span> {lookupDetail?.last_seen_at ? fmtDate(lookupDetail.last_seen_at) : lookupDetail ? "—" : "…"}</p>
                    <p>
                      <span className="text-[var(--dim)]">{L(lang, "ပစ်ဒဏ် (Strikes):", "Strikes:")}</span>{" "}
                      <b className={selectedPlayer.strikes >= 2 ? "text-rose-300" : ""}>⚠️ {selectedPlayer.strikes}/3</b>
                      {selectedPlayer.strikes_detail.length > 0 && (
                        <span className="text-[11px] text-[var(--dim)]">
                          {" — "}{selectedPlayer.strikes_detail.map((sd) => `${sd.source} (${fmtDate(sd.created_at)} → ${L(lang, "ပျောက်", "expires")} ${fmtDate(sd.expires_at)})`).join(", ")}
                        </span>
                      )}
                    </p>
                    {/* Batch 47: effective minimum keep balance — the
                        per-player override when set, else the global
                        withdraw_min_coins fallback. */}
                    <p>
                      <span className="text-[var(--dim)]">{L(lang, "ချန်ထားရမယ့် အနည်းဆုံး balance:", "Min keep balance:")}</span>{" "}
                      {selectedPlayer.min_keep_balance != null
                        ? <>🪙 {selectedPlayer.min_keep_balance.toLocaleString()} <span className="text-[11px] text-[var(--dim)]">{L(lang, "(ဒီ player အတွက် သီးသန့်)", "(per-player)")}</span></>
                        : <>🪙 {settings.withdraw_min_coins.toLocaleString()} <span className="text-[11px] text-[var(--dim)]">{L(lang, "(global)", "(global)")}</span></>}
                    </p>
                  </div>
                  {(isOwnerUser || isAdminUser) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input aria-label={`Adjust coins for ${selectedPlayer.name}`} {...FIELDS.adminPlayerAction.amount} className={`${inputCls} w-24`}
                        value={adjustAmt[selectedPlayer.id] ?? ""} placeholder="± coins"
                        onChange={(e) => setAdjustAmt({ ...adjustAmt, [selectedPlayer.id]: Number(e.target.value) })} />
                      <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "adjust_coins", amount: adjustAmt[selectedPlayer.id] ?? 0 })}>
                        {L(lang, "Coin ညှိ", "Adjust")}
                      </button>
                      {isOwnerUser && (
                        <ThemedSelect label={`Role for ${selectedPlayer.name}`} className="w-28 shrink-0" value={selectedPlayer.role}
                          onChange={(v) => playerMut.mutate({ pid: selectedPlayer.id, action: "set_role", role: v })}
                          options={["player", "support", "moderator", "admin"].map((r) => ({ value: r, label: r, icon: ROLE_META[r] }))} />
                      )}
                    </div>
                  )}
                  {(isOwnerUser || isAdminUser) && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <input aria-label={`Min keep balance for ${selectedPlayer.name}`} {...FIELDS.setPlayerMinKeep.min_keep_balance} className={`${inputCls} w-28`}
                        value={minKeepAmt[selectedPlayer.id] ?? (selectedPlayer.min_keep_balance != null ? String(selectedPlayer.min_keep_balance) : "")}
                        placeholder={L(lang, "ချန်ထားရမယ့် balance", "Min keep")}
                        onChange={(e) => setMinKeepAmt({ ...minKeepAmt, [selectedPlayer.id]: e.target.value })} />
                      <button type="button" className={btnGhost} disabled={minKeepMut.isPending}
                        onClick={() => {
                          const raw = (minKeepAmt[selectedPlayer.id] ?? (selectedPlayer.min_keep_balance != null ? String(selectedPlayer.min_keep_balance) : "")).trim();
                          minKeepMut.mutate({ id: selectedPlayer.id, value: raw === "" ? null : Math.max(0, Math.floor(Number(raw)) || 0) });
                        }}>
                        {L(lang, "ချန်ထားရမယ့် အနည်းဆုံး balance သိမ်း", "Save min keep")}
                      </button>
                      <span className="text-[11px] text-[var(--dim)]">{L(lang, "ဗလာ ထားရင် global သုံးမယ် • confirmation + PIN လိုပါတယ်", "Empty = use global • needs confirmation + PIN")}</span>
                    </div>
                  )}
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "warn" })}>{L(lang, "သတိပေး", "Warn")}</button>
                    <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "add_strike" })}>⚠️ {L(lang, "ပစ်ဒဏ် ထည့် (Strike)", "Add strike")}</button>
                    <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "temp_ban" })}>{L(lang, "ယာယီ ပိတ်", "Temp ban")}</button>
                    <button type="button" className={btnDanger} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "perm_ban" })}>{L(lang, "အပြီးတိုင် ပိတ်", "Perm ban")}</button>
                    <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "unban" })}>{L(lang, "Unban", "Unban")}</button>
                    <button type="button" className={btnGhost} onClick={() => playerMut.mutate({ pid: selectedPlayer.id, action: "flag_suspicious" })}>{L(lang, "🚩 သံသယ မှတ်", "🚩 Flag")}</button>
                  </div>
                  {(isOwnerUser || isAdminUser) && (
                    <div className="mt-2">
                      {deleteConfirmId === selectedPlayer.id ? (
                        <div className="rounded-xl border border-rose-400/50 bg-rose-500/10 p-2.5">
                          <p className="font-bold text-rose-200">⚠️ {L(lang, "အကောင့် အပြီးတိုင် ဖျက်မှာလား?", "Delete this account permanently?")}</p>
                          <p className="mt-1 text-[12px]">🪙 {selectedPlayer.balance} + ⭐ {selectedPlayer.points} {L(lang, "ပျက်သွားမယ်။ Ban မဟုတ်ပါ — ဒီ Google အကောင့်နဲ့ အသစ်ပြန်ဖွင့်လို့ရပါတယ်။", "will be lost. This is NOT a ban — they can re-register with the same Google account.")}</p>
                          <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "အပေါ်က security confirmation ဖွင့်ပြီး PIN ထည့်ထားရပါမယ်။", "Turn on the security confirmation above and enter your PIN.")}</p>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            <button type="button" className={btnDanger} disabled={deleteMut.isPending} onClick={() => deleteMut.mutate(selectedPlayer.id)}>
                              {L(lang, "အတည်ပြု ဖျက်မည်", "Confirm delete")}
                            </button>
                            <button type="button" className={btnGhost} onClick={() => setDeleteConfirmId(null)}>
                              {L(lang, "မဖျက်တော့ပါ", "Cancel")}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className={btnDanger} onClick={() => setDeleteConfirmId(selectedPlayer.id)}>
                          🗑️ {L(lang, "အကောင့် ဖျက်", "Delete account")}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
              <p className="mt-2 text-[11px] text-[var(--dim)]">{L(lang, "Coin ညှိခြင်း၊ role ပြောင်းခြင်း၊ ban တွေက confirmation လိုပါတယ်။ Owner role ကို ဒီကနေ ပြောင်းလို့ မရပါ။", "Coin adjustments, role changes and bans need the security confirmation. The Owner role cannot be changed here.")}</p>
            </div>

            {/* Batch 33: MLBB ID verification audit (Owner/Admin only). */}
            {(isOwnerUser || isAdminUser) && (
              <div className={cardCls}>
                <p className="font-bold">🔍 {L(lang, "MLBB ID စစ်ဆေးမှု", "MLBB ID verification")}</p>
                <p className="mt-1 text-[12px] text-[var(--dim)]">
                  {L(lang, "အတည်ပြုပြီး", "Verified")} {auditQ.data?.counts.verified ?? "…"} • {L(lang, "မစစ်ရသေး", "Not yet checked")} {auditQ.data?.counts.unverified ?? "…"} • {L(lang, "သတိပေးထား", "Flagged")} {auditQ.data?.counts.flagged ?? "…"}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <button type="button" className={btnPrimary} disabled={auditRunning} onClick={() => void runAudit()}>
                    {auditRunning ? L(lang, "စစ်နေပါတယ်…", "Checking…") : L(lang, "စစ်မယ်", "Run audit")}
                  </button>
                  {auditProgress && <span className="text-[12px]">{auditProgress}</span>}
                </div>
                <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "MLBB ID မတွေ့တဲ့ အကောင့်ကို 2 ရက် grace ပေးပြီး သတိပေးပါတယ် — အကောင့် ဖျက်တာကို admin ကိုယ်တိုင် ဒီကနေ လုပ်ရပါမယ် (auto-delete မရှိပါ)။", "Accounts with no MLBB ID found get a 2-day grace warning — deletion is done manually by an admin here (no auto-delete).")}</p>
                {(auditQ.data?.flagged ?? []).length > 0 && (
                  <div className="mt-2 grid gap-2">
                    {(auditQ.data?.flagged ?? []).map((p) => (
                      <div key={p.id} className="rounded-xl border border-rose-400/40 bg-[var(--surface-alt)] p-2.5">
                        <p className="font-bold">{p.name} <span className="text-[11px] font-normal text-[var(--dim)]">#{p.id} • {p.game_name || "—"}</span></p>
                        <p className="mt-0.5 text-[12px]">MLBB {p.mlbb_id} (Server {p.server_id}) • IP: {p.register_ip || "—"}</p>
                        <p className="text-[11px] text-[var(--dim)]">{L(lang, "ဖွင့်ရက်:", "Joined:")} {fmtDate(p.created_at)} • {L(lang, "နောက်ဆုံး ရက်:", "Deadline:")} {fmtDate(p.grace_ends_at)} • 🪙 {p.balance} • W/L {p.wins}/{p.losses}</p>
                        {deleteConfirmId === p.id ? (
                          <div className="mt-2">
                            <p className="text-[11px] text-[var(--dim)]">{L(lang, "အပေါ်က security confirmation ဖွင့်ပြီး PIN ထည့်ထားရပါမယ်။", "Turn on the security confirmation above and enter your PIN.")}</p>
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              <button type="button" className={btnDanger} disabled={deleteMut.isPending} onClick={() => deleteMut.mutate(p.id)}>
                                {L(lang, "အတည်ပြု ဖျက်မည်", "Confirm delete")}
                              </button>
                              <button type="button" className={btnGhost} onClick={() => setDeleteConfirmId(null)}>
                                {L(lang, "မဖျက်တော့ပါ", "Cancel")}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button type="button" className={`${btnDanger} mt-2`} onClick={() => setDeleteConfirmId(p.id)}>
                            🗑️ {L(lang, "ဖျက်မယ်", "Delete")}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
                <div className="mt-3">
                  <p className="font-bold text-[13px]">🗑️ {L(lang, "ဖျက်ထားတဲ့ အကောင့်များ", "Deleted accounts")}</p>
                  {(deletedQ.data?.accounts ?? []).length === 0 ? (
                    <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "ဖျက်ထားတာ မရှိသေးပါ", "No deleted accounts yet")}</p>
                  ) : (
                    <div className="mt-2 grid gap-2">
                      {(deletedQ.data?.accounts ?? []).map((d) => (
                        <div key={d.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5 text-[12px]">
                          <p className="font-bold">{d.name} <span className="text-[11px] font-normal text-[var(--dim)]">#{d.player_id ?? "—"}</span></p>
                          <p className="text-[11px] text-[var(--dim)]">MLBB {d.mlbb_id || "—"} • IP: {d.register_ip || "—"} • {d.reason}</p>
                          <p className="text-[11px] text-[var(--dim)]">{L(lang, "ဖျက်သူ:", "Deleted by:")} {d.deleted_by} • {fmtDate(d.deleted_at)}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Batch 39: လချုပ် — monthly summary (Owner/Admin only). */}
            {(isOwnerUser || isAdminUser) && (() => {
              const curKey = yangonMonthKeyClient(Date.now());
              const viewKey = monthlyQ.data?.month || summaryMonth || curKey;
              const np = monthlyQ.data?.new_players;
              return (
                <div className={cardCls}>
                  <div className="flex items-center justify-between gap-2">
                    <p className="font-bold">📊 {L(lang, "လချုပ်", "Monthly summary")}</p>
                    <div className="flex items-center gap-1.5">
                      <button type="button" className={btnGhost} aria-label={L(lang, "ရှေ့လ", "Previous month")}
                        onClick={() => setSummaryMonth(shiftMonthKey(viewKey, -1))}>‹</button>
                      <span className="min-w-28 text-center font-bold">{burmeseMonthLabel(viewKey)}</span>
                      <button type="button" className={btnGhost} aria-label={L(lang, "နောက်လ", "Next month")}
                        disabled={viewKey >= curKey}
                        onClick={() => setSummaryMonth(shiftMonthKey(viewKey, 1))}>›</button>
                    </div>
                  </div>
                  {monthlyQ.data && !monthlyQ.data.ok && (
                    <p className="mt-2 text-[12px] text-rose-300">{monthlyQ.data.error}</p>
                  )}
                  <div className="mt-2 grid grid-cols-2 gap-2 text-center">
                    <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="text-[17px] font-black text-emerald-300">👥 {np?.count ?? "…"}</p>
                      <p className="text-[10px] text-[var(--dim)]">{L(lang, "ကစားသမား အသစ်", "New players")}{(np?.probe_count ?? 0) > 0 ? ` • probe ${np?.probe_count}` : ""}</p>
                    </div>
                    <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="text-[17px] font-black">⚔️ {monthlyQ.data?.matches_played ?? "…"}</p>
                      <p className="text-[10px] text-[var(--dim)]">{L(lang, "ပြီးဆုံး ပွဲစဉ်", "Matches played")}</p>
                    </div>
                    <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="text-[17px] font-black text-[#f3d27a]">🪙 {(monthlyQ.data?.fee_total_coins ?? 0).toLocaleString()}</p>
                      <p className="text-[10px] text-[var(--dim)]">{L(lang, "Platform fee စုစုပေါင်း (coin)", "Total platform fee (coins)")}</p>
                    </div>
                    <div className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                      <p className="text-[17px] font-black">🎯 {(monthlyQ.data?.stake_total_coins ?? 0).toLocaleString()}</p>
                      <p className="text-[10px] text-[var(--dim)]">{L(lang, "Stake စုစုပေါင်း (coin)", "Total stake volume (coins)")}</p>
                    </div>
                  </div>
                  {(np?.list ?? []).length > 0 && (
                    <div className="mt-2 grid gap-1.5">
                      {(np?.list ?? []).map((p) => (
                        <div key={p.id} className="flex items-baseline justify-between gap-2 rounded-xl bg-[var(--surface-alt)] px-2.5 py-1.5 text-[12px]">
                          <span className="min-w-0 truncate font-bold">{p.name} <span className="text-[11px] font-normal text-[var(--dim)]">{p.game_name || ""}</span></span>
                          <span className="shrink-0 text-[11px] text-[var(--dim)]">MLBB {p.mlbb_id || "—"}{p.server_id ? ` (${p.server_id})` : ""} • {fmtDate(p.joined_at)}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  {(np?.list ?? []).length === 0 && monthlyQ.data?.ok && (
                    <p className="mt-2 text-[12px] text-[var(--dim)]">{L(lang, "ဒီလမှာ ကစားသမား အသစ် မရှိပါ", "No new players in this month")}</p>
                  )}
                  <div className="mt-3">
                    <p className="font-bold text-[13px]">🗂️ {L(lang, "သိမ်းထားတဲ့ လချုပ် report များ", "Saved monthly reports")}</p>
                    <p className="mt-0.5 text-[11px] text-[var(--dim)]">{L(lang, "Report တွေ 10 ရက် ကျော်မှ ဖျက်လို့ရပါတယ်", "Reports can be deleted once they are older than 10 days")}</p>
                    {(monthlyQ.data?.saved_reports ?? []).length === 0 ? (
                      <p className="mt-1 text-[12px] text-[var(--dim)]">{L(lang, "သိမ်းထားတာ မရှိသေးပါ", "No saved reports yet")}</p>
                    ) : (
                      <div className="mt-2 grid gap-2">
                        {(monthlyQ.data?.saved_reports ?? []).map((r) => (
                          <div key={r.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5 text-[12px]">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <p className="font-bold">{burmeseMonthLabel(r.month)} <span className="text-[11px] font-normal text-[var(--dim)]">{r.month}</span></p>
                                <p className="text-[11px] text-[var(--dim)]">
                                  👥 {r.summary.new_players.count}{(r.summary.new_players.probe_count ?? 0) > 0 ? ` (probe ${r.summary.new_players.probe_count})` : ""} • ⚔️ {r.summary.matches_played} • 🪙 {r.summary.fee_total_coins.toLocaleString()} • 🎯 {r.summary.stake_total_coins.toLocaleString()}
                                </p>
                                <p className="text-[11px] text-[var(--dim)]">{L(lang, "သိမ်းရက်:", "Saved:")} {fmtDate(r.created_at)} • {r.created_by}</p>
                              </div>
                              {r.deletable && (
                                reportDelId === r.id ? (
                                  <div className="shrink-0 text-right">
                                    <p className="text-[11px] text-[var(--dim)]">{L(lang, "အပေါ်က security confirmation + PIN လိုပါတယ်", "Needs the security confirmation + PIN above")}</p>
                                    <div className="mt-1 flex justify-end gap-1.5">
                                      <button type="button" className={btnDanger} disabled={reportDelMut.isPending} onClick={() => reportDelMut.mutate(r.id)}>
                                        {L(lang, "အတည်ပြု ဖျက်မည်", "Confirm delete")}
                                      </button>
                                      <button type="button" className={btnGhost} onClick={() => setReportDelId(null)}>
                                        {L(lang, "မဖျက်တော့ပါ", "Cancel")}
                                      </button>
                                    </div>
                                  </div>
                                ) : (
                                  <button type="button" className={`${btnDanger} shrink-0`} onClick={() => setReportDelId(r.id)}>
                                    🗑️ {L(lang, "ဖျက်မယ်", "Delete")}
                                  </button>
                                )
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {sec === "reports" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <p className="font-bold">⚖️ {L(lang, "Dispute ဖြေရှင်းရန်", "Resolve disputes")}</p>
              <div className="mt-2 grid gap-2">
                {(disputes.data?.matches ?? []).map((m) => (
                  <div key={m.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <div className="flex items-center gap-2">
                      <RoleArtImg heroRule={m.hero_rule} size={34} />
                      <div className="min-w-0">
                        <p className="font-bold">Match {m.code} <span className="text-[11px] font-normal text-[var(--dim)]">#{m.id}</span></p>
                        <p className="text-[11px] text-[var(--dim)]">{matchDescriptor(lang, m)} • Pot 🪙 {m.pot} • Fee 🪙 {m.fee_amount}</p>
                      </div>
                    </div>
                    {!!m.fee_breakdown && (() => {
                      try {
                        const rows = JSON.parse(m.fee_breakdown) as { player_id: number; stake: number; rate: number; fee: number }[];
                        const nm = (id: number) => [...m.team_a_roster, ...m.team_b_roster].find((r) => r.player.id === id)?.player.name ?? (id === m.player_a.id ? m.player_a.name : id === m.player_b.id ? m.player_b.name : `#${id}`);
                        return <p className="mt-0.5 text-[11px] text-[var(--dim)]">VIP fee: {rows.map((r) => `${nm(r.player_id)} ${r.stake.toLocaleString()}×${r.rate}%=${r.fee}`).join(" • ")}</p>;
                      } catch { return null; }
                    })()}
                    {(m.disputes ?? []).map((d) => (
                      <div key={d.id} className="mt-1.5">
                        <p className="text-[11px] font-semibold">⚖️ {d.filer_name} (Team {d.side}) — {d.evidence_urls.length} {L(lang, "ပုံ", "screenshots")}</p>
                        {!!d.reason && <p className="mt-0.5 text-[11px] text-[var(--dim)]">📝 {d.reason}</p>}
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {d.evidence_urls.map((u, i) => (
                            <a key={i} href={privBlobUrl(u)} target="_blank" rel="noreferrer">
                              <img src={privBlobUrl(u)} alt={`${d.filer_name} dispute screenshot ${i + 1}`} className="h-16 w-16 rounded-lg object-cover" />
                            </a>
                          ))}
                        </div>
                      </div>
                    ))}
                    <div className="mt-1 grid gap-1">
                      {([
                        { tag: "A", p: m.player_a, result: m.a_result, ev: m.a_evidence_url, roster: m.team_a_roster },
                        { tag: "B", p: m.player_b, result: m.b_result, ev: m.b_evidence_url, roster: m.team_b_roster },
                      ]).map((side) => (
                        <div key={side.p.id}>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="flex-1 font-semibold">Team {side.tag} — {side.p.name} <span className="text-[11px] font-normal text-[var(--dim)]">{side.result ?? "—"}</span></span>
                            {side.ev && <a href={privBlobUrl(side.ev)} target="_blank" rel="noreferrer" className="text-[#f3d27a] underline">proof</a>}
                            <button type="button" className={btnGhost} onClick={() => disputeMut.mutate({ matchId: m.id, winnerId: side.p.id })}>
                              {L(lang, "အနိုင်ပေး", "Winner")}
                            </button>
                          </div>
                          {side.roster.length > 1 && (
                            <p className="mt-0.5 text-[11px] text-[var(--dim)]">👥 {side.roster.map((r) => r.player.name).join(" • ")}</p>
                          )}
                        </div>
                      ))}
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" className={btnGhost} onClick={() => disputeMut.mutate({ matchId: m.id, winnerId: -1 })}>
                          🤝 Draw — 50/50 ခွဲပေး
                        </button>
                        <button type="button" className={btnGhost} onClick={() => disputeMut.mutate({ matchId: m.id, winnerId: 0 })}>
                          {L(lang, "နှစ်ဦးစလုံး ပြန်အမ်း", "Refund both")}
                        </button>
                        <button type="button" className={btnGhost} aria-expanded={penArm[m.id] !== undefined}
                          onClick={() => setPenArm((s) => { const n = { ...s }; if (n[m.id] !== undefined) delete n[m.id]; else n[m.id] = 0; return n; })}>
                          ⚖️ {L(lang, "ပြစ်ဒဏ် ထည့်မည်", "Add penalty")}
                        </button>
                      </div>
                      {penArm[m.id] !== undefined && (() => {
                        const roster = [...m.team_a_roster, ...m.team_b_roster];
                        const penParts = m.participants.length > 0
                          ? m.participants.map((pt) => ({ id: pt.player_id, name: roster.find((r) => r.player.id === pt.player_id)?.player.name ?? `#${pt.player_id}` }))
                          : [{ id: m.player_a.id, name: m.player_a.name }, { id: m.player_b.id, name: m.player_b.name }];
                        const selPen = penPlayer[m.id] ?? penParts[0]?.id ?? 0;
                        const fineVal = Math.max(0, Math.floor(Number(penFine[m.id] ?? "") || 0));
                        return (
                          <div className="pop-enter mt-1 grid gap-1.5 rounded-lg bg-black/20 p-2">
                            <p className="text-[11px] text-[var(--dim)]">{L(lang, "ပြစ်ဒဏ်က အနိုင်ပေးမှသာ သက်ရောက်ပါတယ် (Owner/Admin သာ) — အရင် အနိုင်ရသူ ရွေးပါ၊ ပြီးရင် ဒီကခလုတ်နဲ့ ဆုံးဖြတ်ပါ။", "Penalty applies only with a win award (Owner/Admin only) — pick the winner, then resolve from here.")}</p>
                            <div className="flex items-center gap-2 text-[12px]">
                              <span className="shrink-0 text-[var(--dim)]">{L(lang, "ပြစ်ဒဏ်ခံရသူ", "Penalize")}</span>
                              <ThemedSelect label={L(lang, "ပြစ်ဒဏ်ခံရသူ ရွေးပါ", "Penalty player")} className="min-w-0 flex-1"
                                value={selPen}
                                onChange={(v) => setPenPlayer((s) => ({ ...s, [m.id]: Number(v) }))}
                                options={penParts.map((pp) => ({ value: pp.id, label: pp.name }))} />
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="flex items-center gap-1.5 text-[12px]">
                                <span className="text-[var(--dim)]">{L(lang, "ဒဏ်ငွေ", "Fine")}</span>
                                <input aria-label={L(lang, "ဒဏ်ငွေ coin", "Fine coins")} type="number" min={0} className={`${inputCls} w-24`}
                                  value={penFine[m.id] ?? ""} placeholder="0"
                                  onChange={(e) => setPenFine((s) => ({ ...s, [m.id]: e.target.value }))} />
                                <span className="text-[11px] text-[var(--dim)]">🪙</span>
                              </label>
                              <label className="flex items-center gap-1.5 text-[12px]">
                                <input type="checkbox" checked={penBan[m.id] ?? false}
                                  onChange={(e) => setPenBan((s) => ({ ...s, [m.id]: e.target.checked }))} />
                                {L(lang, "အပြီးတိုင် ပိတ် (perm ban)", "Perm ban")}
                              </label>
                              <label className="flex items-center gap-1.5 text-[12px]">
                                <input type="checkbox" checked={penStrike[m.id] ?? false}
                                  onChange={(e) => setPenStrike((s) => ({ ...s, [m.id]: e.target.checked }))} />
                                {L(lang, "ပစ်ဒဏ် ၁ ခု ထည့် (strike)", "Add 1 strike")}
                              </label>
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {[{ tag: "A", p: m.player_a }, { tag: "B", p: m.player_b }].map(({ tag, p }) => (
                                <button key={p.id} type="button" className={btnDanger}
                                  onClick={() => disputeMut.mutate({ matchId: m.id, winnerId: p.id, penaltyPlayerId: selPen, penaltyFine: fineVal, penaltyBan: penBan[m.id] ?? false, penaltyStrike: penStrike[m.id] ?? false })}>
                                  🏆 Team {tag} — {p.name} {L(lang, "အနိုင်ပေး + ပြစ်ဒဏ်", "wins + penalty")}
                                </button>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>
                ))}
                {disputes.data && disputes.data.matches.length === 0 && <p className="text-[var(--dim)]">{L(lang, "Dispute မရှိပါ", "No disputes")}</p>}
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">🚩 {L(lang, "Report ဖြေရှင်းရန်", "Resolve reports")}</p>
              <div className="mt-2 grid gap-2">
                {openReports.map((r) => {
                  const ms = r.match_summary;
                  return (
                  <div key={r.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                    <p className="font-bold">#{r.case_code} — {r.reason}</p>
                    <p className="text-[11px] text-[var(--dim)]">From {r.reporter_name} → {r.target_name} • {r.status}{r.action_taken ? ` • ${r.action_taken}` : ""}{r.match_code ? ` • 🔖 Match ${r.match_code}` : ""}</p>
                    {r.hold_status !== "" && (
                      <p className="mt-1 inline-block rounded-full bg-amber-400/15 px-2 py-0.5 text-[11px] font-bold text-amber-300">
                        ⏸️ {r.hold_amount.toLocaleString()} / {r.hold_received.toLocaleString()}
                        <span className="ml-1 font-normal text-amber-200/70">{r.hold_status === "active" ? L(lang, "ထိန်းထားဆဲ", "held") : L(lang, "ပြီးဆုံး", "resolved")}</span>
                      </p>
                    )}
                    {r.detail && <p className="text-[12px]">{r.detail}</p>}
                    <button type="button" className={`${btnGhost} mt-1.5 px-2 py-1 text-[11px]`} aria-expanded={openReportId === r.id}
                      onClick={() => setOpenReportId(openReportId === r.id ? 0 : r.id)}>
                      {openReportId === r.id ? L(lang, "အသေးစိတ် ပိတ်မည်", "Hide details") : L(lang, "🔍 အသေးစိတ် / ဆုံးဖြတ်ချက်", "Details / decision")}
                    </button>
                    {openReportId === r.id && (
                      <div className="pop-enter mt-2 grid gap-2 rounded-lg bg-black/20 p-2.5">
                        {ms && (
                          <>
                            <p className="font-bold">🔖 Match {ms.code} <span className="text-[11px] font-normal text-[var(--dim)]">#{ms.match_id}</span></p>
                            <p className="text-[12px]">{arenaLabel(lang, ms.arena)} • {ms.team_size}v{ms.team_size} • {ms.status} • 🪙 {L(lang, "ဝင်ကြေး (တစ်ယောက်)", "Stake (per player)")} {ms.stake_coins.toLocaleString()} • 🎯 Pot {ms.pot_coins.toLocaleString()} • Fee {ms.fee_coins.toLocaleString()}</p>
                            {ms.winner_name && <p className="text-[12px]">🏆 {L(lang, "အနိုင်ရသူ", "Winner")}: <b>{ms.winner_name}</b></p>}
                            {ms.hold_status !== "" && (
                              <p className="text-[12px] text-amber-300">⏸️ {L(lang, "ထိန်းထားငွေ", "Held coins")}: {ms.held_amount.toLocaleString()} / {ms.hold_received.toLocaleString()} ({ms.hold_status === "active" ? L(lang, "ထိန်းထားဆဲ", "held") : L(lang, "ပြီးဆုံး", "resolved")})</p>
                            )}
                            {([
                              { tag: "A", side: ms.side_a, result: ms.a_result, ev: ms.a_evidence_url },
                              { tag: "B", side: ms.side_b, result: ms.b_result, ev: ms.b_evidence_url },
                            ]).map((row) => (
                              <div key={row.tag} className="rounded-lg bg-[var(--surface)] p-2">
                                <p className="font-bold">Team {row.tag} — {row.side.leader_name}{row.side.leader_game_name ? <span className="text-[11px] font-semibold text-[#f3d27a]"> 🎮 {row.side.leader_game_name}</span> : null}</p>
                                {row.side.members.length > 1 && (
                                  <div className="mt-1 grid gap-0.5">
                                    {row.side.members.map((mb, mi) => (
                                      <p key={mi} className="text-[12px]">• {mb.name}{mb.game_name ? <span className="text-[#f3d27a]"> 🎮 {mb.game_name}</span> : null}</p>
                                    ))}
                                  </div>
                                )}
                                <p className="mt-1 text-[12px]">{L(lang, "တင်ထားသော ရလဒ်", "Submitted result")}: <b>{row.result || "—"}</b></p>
                                {row.ev && (
                                  <button type="button" className="mt-1 block" aria-label={L(lang, "သက်သေ ပုံ အပြည့် ကြည့်မည်", "View evidence full size")} onClick={() => setReportZoom(privBlobUrl(row.ev))}>
                                    <FitImg src={privBlobUrl(row.ev)} alt={`Team ${row.tag} result evidence`} frameClassName="h-24 w-24 rounded-lg border border-[var(--border)]" />
                                  </button>
                                )}
                              </div>
                            ))}
                            {ms.rules.length > 0 && (
                              <div>
                                <p className="font-bold">📜 {L(lang, "ပွဲစဉ် စည်းကမ်းများ (တံဆိပ်ခတ်ထားသည့်အတိုင်း)", "Match rules (as stamped)")}</p>
                                <div className="mt-0.5 grid gap-0.5">
                                  {ms.rules.map((rule, ri) => <p key={ri} className="text-[12px]">• {rule}</p>)}
                                </div>
                              </div>
                            )}
                            <div>
                              <p className="font-bold">🏆 {L(lang, "Match အနိုင်ရသူ ဆုံးဖြတ်ရန်", "Decide the match winner")}</p>
                              <div className="mt-1 grid gap-1.5">
                                {([
                                  { tag: "A", side: ms.side_a },
                                  { tag: "B", side: ms.side_b },
                                ]).map((row) => (
                                  <button key={row.tag} type="button" className={btnGhost} disabled={reportWinMut.isPending}
                                    onClick={() => reportWinMut.mutate({ reportId: r.id, winnerId: row.side.leader_id })}>
                                    🏆 Team {row.tag} — {row.side.leader_name} {L(lang, "အနိုင်ပေး", "wins")}
                                  </button>
                                ))}
                                <div className="flex flex-wrap gap-1.5">
                                  <button type="button" className={btnGhost} disabled={reportWinMut.isPending}
                                    onClick={() => reportWinMut.mutate({ reportId: r.id, winnerId: -1 })}>
                                    🤝 Draw — 50/50 ခွဲပေး
                                  </button>
                                  <button type="button" className={btnGhost} disabled={reportWinMut.isPending}
                                    onClick={() => reportWinMut.mutate({ reportId: r.id, winnerId: 0 })}>
                                    {L(lang, "နှစ်ဦးစလုံး ပြန်အမ်း", "Refund both")}
                                  </button>
                                </div>
                              </div>
                              <p className="mt-1 text-[11px] text-[var(--dim)]">{L(lang, "Dispute ဖြစ်နေဆဲ match ဆိုရင် Dispute screen လိုပဲ ချက်ချင်း settle လုပ်ပါတယ်။ ပြီးဆုံးပြီး match ဆိုရင် အနိုင်ရသူ မှတ်တမ်းကို ပြင်ပြီး — တစ်ဖက်ကို အနိုင်ပေးရင် ထိန်းထားငွေကို report တင်သူထံ လွှဲဖို့ hold ကိုပါ ဆုံးဖြတ်ပေးပါတယ် (Owner/Admin + အပေါ်က security confirmation လိုပါတယ်)။", "A still-disputed match settles immediately, exactly like the Dispute screen. For a completed match this corrects the recorded winner — and awarding the win against the reported player also settles the coin hold in the reporter's favour (Owner/Admin + the security confirmation above required).")}</p>
                            </div>
                          </>
                        )}
                        <div>
                          <p className="font-bold">🚩 {L(lang, "Report အသေးစိတ်", "Report details")}</p>
                          <p className="text-[12px]">{L(lang, "တင်သူ", "Reporter")}: {r.reporter_name} → {L(lang, "အတင်ခံရသူ", "Reported")}: {r.target_name}</p>
                          <p className="text-[12px]">{L(lang, "အကြောင်းရင်း", "Reason")}: {r.reason} • {r.status}{r.action_taken ? ` • ${r.action_taken}` : ""} • {fmtDate(r.created_at)}</p>
                          {r.detail && <p className="text-[12px]">{r.detail}</p>}
                          {r.screenshot_url && (
                            <button type="button" className="mt-1 block" aria-label={L(lang, "Report screenshot အပြည့် ကြည့်မည်", "View report screenshot full size")} onClick={() => setReportZoom(privBlobUrl(r.screenshot_url))}>
                              <FitImg src={privBlobUrl(r.screenshot_url)} alt="Report screenshot" frameClassName="h-24 w-24 rounded-lg border border-[var(--border)]" />
                            </button>
                          )}
                        </div>
                        <p className="text-[11px] text-[var(--dim)]">{L(lang, "မှတ်ချက်: \"သတိပေး\" ရွေးရင် ပစ်ဒဏ် ၁ ခုပါ အလိုအလျောက် မှတ်ပါတယ် — ပစ်ဒဏ် ၃ ခု ပြည့်ရင် အကောင့် အပြီးတိုင် ပိတ်ပြီး လက်ကျန် coin သိမ်းပါတယ်။", "Note: choosing \"Warning\" also records 1 strike — at 3 strikes the account is permanently banned and its coin balance is forfeited.")}</p>
                        <div className="flex flex-wrap gap-1.5">
                          {(["none", "warning", "temp_ban", "perm_ban"] as const).map((a) => (
                            <button key={a} type="button" className={a === "perm_ban" ? btnDanger : btnGhost}
                              onClick={() => reportMut.mutate({ id: r.id, action: a })}>
                              {a === "none" ? L(lang, "ဘာမှ မလုပ်", "No action") : a === "warning" ? L(lang, "သတိပေး", "Warning") : a === "temp_ban" ? L(lang, "ယာယီ ပိတ်", "Temp ban") : L(lang, "အပြီးတိုင် ပိတ်", "Perm ban")}
                            </button>
                          ))}
                          {r.match_id != null && (
                            <button type="button" className={btnGhost}
                              onClick={() => reportMut.mutate({ id: r.id, action: "uphold" })}>
                              {L(lang, "✔ Report မှန်ကန် — ထိန်းထားငွေ လွှဲပေးမည်", "Upheld — transfer held coins")}
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                  );
                })}
                {reports.data && openReports.length === 0 && <p className="text-[var(--dim)]">{L(lang, "Report မရှိပါ", "No reports")}</p>}
                {reportZoom && (
                  <div className="fade-enter fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" onClick={() => setReportZoom("")}>
                    <img src={reportZoom} alt="Report evidence full size" className="pop-enter max-h-[85vh] max-w-full rounded-xl object-contain" />
                    <button type="button" className={`${btnGhost} absolute right-4 top-4`} onClick={() => setReportZoom("")}>✕</button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {sec === "tickets" && (
          <div className={cardCls}>
            <p className="font-bold">🎫 {L(lang, "Support tickets ဖြေရှင်းရန်", "Support tickets")}</p>
            <div className="mt-2 grid gap-2">
              {(allTickets.data?.tickets ?? []).map((t) => (
                <div key={t.id} className="rounded-xl bg-[var(--surface-alt)] p-2.5">
                  <p className="font-bold">{t.topic} <span className="text-[11px] font-normal text-[var(--dim)]">— {t.name} • {t.status}</span></p>
                  <div className="mt-1 grid max-h-36 gap-1 overflow-auto">
                    <p className="rounded-lg bg-black/20 p-1.5 text-[12px]"><b>{t.name}:</b> {t.message}</p>
                    {t.reply && <p className="rounded-lg bg-[#e9c767]/10 p-1.5 text-[12px]"><b>Support:</b> {t.reply}</p>}
                  </div>
                  {t.status !== "closed" && (
                    <div className="mt-1.5 flex gap-1.5">
                      <input aria-label="Reply" className={inputCls} value={replyText[t.id] ?? ""}
                        onChange={(e) => setReplyText({ ...replyText, [t.id]: e.target.value })} placeholder={L(lang, "အဖြေ ရေးပါ", "Write a reply")} />
                      <button type="button" className={btnPrimary} onClick={() => ticketReplyMut.mutate(t.id)}>{L(lang, "ပို့မည်", "Send")}</button>
                    </div>
                  )}
                </div>
              ))}
              {allTickets.data && allTickets.data.tickets.length === 0 && <p className="text-[var(--dim)]">{L(lang, "Ticket မရှိပါ", "No tickets")}</p>}
            </div>
          </div>
        )}

        {sec === "content" && (
          <div className="mt-3 grid gap-3">
            <div className={cardCls}>
              <p className="font-bold">🎨 {L(lang, "Branding / Announcement / Hero / Timers", "Branding, announcement, heroes & timers")}</p>
              <div className="mt-2 grid gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--dim)]">Accent</span>
                  <input aria-label="Accent color" type="color" value={accentColor} onChange={(e) => setAccentColor(e.target.value)} />
                  <span className="text-[11px] text-[var(--dim)]">{accentColor}</span>
                </div>
                <input aria-label="Banner title" className={inputCls} value={bannerTitle} onChange={(e) => setBannerTitle(e.target.value)} placeholder="Banner title" />
                <input aria-label="Banner subtitle" className={inputCls} value={bannerSub} onChange={(e) => setBannerSub(e.target.value)} placeholder="Banner subtitle" />
                <textarea aria-label="Announcement (Burmese)" className={inputCls} rows={2} value={annMy} onChange={(e) => setAnnMy(e.target.value)} placeholder={L(lang, "ကြေညာချက် (မြန်မာ)", "Announcement (Burmese)")} />
                <textarea aria-label="Announcement (English)" className={inputCls} rows={2} value={annEn} onChange={(e) => setAnnEn(e.target.value)} placeholder="Announcement (English)" />
                <input aria-label="Banned heroes" className={inputCls} value={bannedHeroes} onChange={(e) => setBannedHeroes(e.target.value)} placeholder={L(lang, "ပိတ်ထားသော hero တွေ (comma)", "Banned heroes (comma separated)")} />
                <textarea aria-label="Custom hero restrictions" className={inputCls} rows={2} value={heroRules} onChange={(e) => setHeroRules(e.target.value)} placeholder={L(lang, "Hero စည်းမျဉ်း အပို", "Custom hero restrictions")} />
                <div className="grid grid-cols-3 gap-2">
                  <label className="block"><span className="text-[var(--dim)]">Ready timeout (min)</span>
                    <input aria-label="Ready timeout" type="number" className={inputCls} value={readyTimeout} onChange={(e) => setReadyTimeout(e.target.value)} /></label>
                  <div className="block"><span className="text-[var(--dim)]">Result timing (fixed)</span>
                    <p className="mt-1 rounded-lg bg-[var(--surface-alt)] px-2 py-2 text-[11px]">{L(lang, "ရလဒ်တင်ခွင့်: ပွဲစပြီး ၆ မိနစ် • ဒုတိယလူ တင်ရန်: ၅ မိနစ် (ပုံသေ — ပြင်လို့ မရပါ)", "Unlock: 6 min after start • Second result: 5 min (fixed — not editable)")}</p></div>
                  <label className="block"><span className="text-[var(--dim)]">Rules version</span>
                    <input aria-label="Rules version" className={inputCls} value={rulesVersion} onChange={(e) => setRulesVersion(e.target.value)} /></label>
                </div>
                <button type="button" className={btnPrimary} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({
                    announcement_my: annMy, announcement_en: annEn, banner_title: bannerTitle, banner_subtitle: bannerSub,
                    accent: accentColor, banned_heroes: bannedHeroes, custom_hero_rules: heroRules,
                    ready_timeout_min: readyTimeout, rules_version: rulesVersion,
                  })}>
                  {L(lang, "Content သိမ်းမည်", "Save content")}
                </button>
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">📜 {L(lang, "Terms / Rules စာသား + version မှတ်တမ်း", "Terms & rules text + version history")}</p>
              <div className="mt-2 grid gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-[var(--dim)]">Terms version</span>
                  <input aria-label="Terms version" className={`${inputCls} w-24`} value={termsVersion} onChange={(e) => setTermsVersion(e.target.value)} />
                </div>
                <textarea aria-label="Terms text" className={inputCls} rows={5} value={termsText} onChange={(e) => setTermsText(e.target.value)} />
                <textarea aria-label="Rules text" className={inputCls} rows={4} value={rulesText} onChange={(e) => setRulesText(e.target.value)} />
                <button type="button" className={btnPrimary} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({ terms_text: termsText, rules_text: rulesText, terms_version: termsVersion })}>
                  {L(lang, "Terms/Rules သိမ်းမည် (version မှတ်တမ်း ဝင်ပါမယ်)", "Save terms/rules (version is recorded)")}
                </button>
                {(admin.data?.terms_history ?? []).length > 0 && (
                  <div className="grid gap-1 text-[11px] text-[var(--dim)]">
                    {admin.data!.terms_history.map((tv) => (
                      <p key={tv.id}>[{tv.kind}] v{tv.version} — {tv.actor} — {fmtDate(tv.created_at)}</p>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">🖼️ {L(lang, "ထိပ် Slideshow ပုံများ", "Top slideshow images")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Home အပေါ်ဆုံးက slideshow ပုံ ၁၀ ပုံကို ဒီကနေ ပြောင်းနိုင်ပါတယ် (JPG/PNG/WebP, အများဆုံး 3MB)။ Slot ၁–၃ က ပုံ မတင်ထားရင် မူရင်း hero ပုံကို ပြပါတယ်။ Slot ၄–၁၀ က ပုံ တင်မှပဲ slideshow မှာ ပါပါမယ်။ ပုံတွေကို ကျပန်း (random) အစဉ်နဲ့ ပြပါတယ်။ ပြောင်းတာက security confirmation လိုပါတယ်။", "Change the 10 home slideshow images here (JPG/PNG/WebP, max 3MB). Slots 1–3 without an upload use the built-in hero image; slots 4–10 join the slideshow only once uploaded. Images rotate in random order. Changing needs the security confirmation.")}
              </p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {([1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const).map((slot) => {
                  const url = settings[`slide_image_${slot}` as keyof Settings] as string;
                  return (
                    <div key={slot} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <p className="font-bold">{L(lang, `ပုံ ${slot}`, `Image ${slot}`)} {url
                        ? <span className="text-[11px] font-normal text-emerald-300">{L(lang, "(ကိုယ်ပိုင် ပုံ သုံးနေသည်)", "(custom image)")}</span>
                        : slot <= 3
                          ? <span className="text-[11px] font-normal text-[var(--dim)]">{L(lang, "(မူရင်း hero ပုံ)", "(default hero)")}</span>
                          : <span className="text-[11px] font-normal text-[var(--dim)]">{L(lang, "(ပုံ မရှိသေး — slideshow မှာ မပါသေး)", "(empty — not in the slideshow yet)")}</span>}
                      </p>
                      {url || slot <= 3 ? (
                        <FitImg src={url || HEROES[slot - 1]!} alt={`Slideshow slot ${slot} preview`} frameClassName="mt-1.5 h-24 w-full rounded-lg border border-[var(--border)]" />
                      ) : (
                        <div className="mt-1.5 flex h-24 w-full items-center justify-center rounded-lg border border-dashed border-[var(--border)] text-[var(--dim)]">🖼️ {L(lang, "ပုံ မရှိသေး", "No image yet")}</div>
                      )}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <label className={`${btnGhost} cursor-pointer`}>
                          {slideBusy === slot ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "ပုံ တင်/ပြောင်း", "Upload / change")}
                          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={slideBusy !== 0}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (!f) return;
                              const verr = validateImageFile(f, lang);
                              if (verr) { setMsg(verr); return; }
                              setSlideBusy(slot);
                              slideMut.mutate({ slot, file: f });
                            }} />
                        </label>
                        {url && (
                          <button type="button" className={btnDanger} disabled={slideDelMut.isPending}
                            onClick={() => slideDelMut.mutate(slot)}>
                            {L(lang, "ဖျက် — မူရင်း ပြန်သုံး", "Remove — use default")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">🎵 {L(lang, "နောက်ခံ သီချင်း / Background Music", "Background Music / နောက်ခံ သီချင်း")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "App ထဲမှာ နောက်ခံကနေ တိုးတိုးလေး ဖွင့်ပေးမယ့် သီချင်းတွေကို ဒီကနေ တင်နိုင်ပါတယ် (MP3/OGG/M4A/WAV, အများဆုံး 12MB, သီချင်း ၁၀ ပုဒ် အထိ)။ သီချင်းတွေကို အစဉ်လိုက် loop ပတ်ပြီး ဖွင့်ပါတယ်။ Browser စည်းကမ်းအရ player က app ကို တစ်ချက် ထိ (tap) ပြီးမှပဲ သီချင်း စဖွင့်ပါတယ်။ ပြောင်းတာက security confirmation လိုပါတယ်။", "Upload background music that plays quietly in the app here (MP3/OGG/M4A/WAV, max 12MB, up to 10 tracks). Tracks loop in playlist order. By browser rule the music starts only after a player taps the app once. Changing needs the security confirmation.")}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <span className="flex-1 font-bold">{L(lang, "နောက်ခံ သီချင်း", "Background music")}</span>
                <button type="button" role="switch" aria-checked={settings.bgm_enabled} aria-label={L(lang, "နောက်ခံ သီချင်း ဖွင့်/ပိတ်", "Background music on/off")}
                  className={`relative h-6 w-11 shrink-0 rounded-full ${settings.bgm_enabled ? "bg-[#e9c767]" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}
                  disabled={bgmToggleMut.isPending}
                  onClick={() => bgmToggleMut.mutate(!settings.bgm_enabled)}>
                  <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow ${settings.bgm_enabled ? "left-[22px]" : "left-0.5"}`} />
                </button>
                <span className="text-[11px] text-[var(--dim)]">{settings.bgm_enabled ? L(lang, "ဖွင့်ထားသည်", "On") : L(lang, "ပိတ်ထားသည်", "Off")}</span>
              </div>
              <div className="mt-2 grid gap-1.5">
                {settings.bgm_tracks.map((t, i) => (
                  <div key={`${t.url}-${i}`} className="flex items-center gap-2 rounded-lg bg-[var(--surface-alt)] px-2.5 py-1.5">
                    <span className="min-w-0 flex-1 truncate">🎵 {t.name || `${L(lang, "သီချင်း", "Track")} ${i + 1}`}</span>
                    <button type="button" className={btnDanger} disabled={bgmDelMut.isPending}
                      onClick={() => bgmDelMut.mutate(i)}>
                      {L(lang, "ဖျက်", "Remove")}
                    </button>
                  </div>
                ))}
                {settings.bgm_tracks.length === 0 && <p className="text-[var(--dim)]">{L(lang, "သီချင်း မရှိသေးပါ", "No tracks yet")}</p>}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <label className={`${btnGhost} cursor-pointer`}>
                  {bgmBusy ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "သီချင်း တင်", "Upload track")}
                  <input type="file" accept="audio/*,.mp3,.ogg,.m4a,.wav" className="hidden" disabled={bgmBusy || settings.bgm_tracks.length >= 10}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (!f) return;
                      const verr = validateAudioFile(f, lang);
                      if (verr) { setMsg(verr); return; }
                      setBgmBusy(true);
                      bgmMut.mutate({ name: f.name.replace(/\.[^.]+$/, ""), file: f });
                    }} />
                </label>
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">🎮 {L(lang, "Wizard ရွေးချယ်ပုံများ (Mode / Hero)", "Wizard selection images (mode / hero)")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Challenge ထောင်တဲ့ wizard မှာ ပြတဲ့ Mode ပုံ ၃ ပုံနဲ့ Hero အိုင်ကွန် ၄ ပုံကို ဒီကနေ အချိန်မရွေး ပြောင်းနိုင်ပါတယ် (JPG/PNG/WebP, အများဆုံး 3MB)။ ပုံ မတင်ထားရင် မူရင်း (default) ပုံကို ပြပါတယ်။ ပြောင်းတာက security confirmation လိုပါတယ်။", "Change the 3 mode images and 4 hero icons shown in the create-challenge wizard here, any time (JPG/PNG/WebP, max 3MB). A slot without an upload shows its built-in default image. Changing needs the security confirmation.")}
              </p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {([
                  { slot: "mode_1v1", my: "Mode ပုံ — 1v1 Room", en: "Mode image — 1v1 Room", fallback: mode1v1Art, round: false },
                  { slot: "mode_classic", my: "Mode ပုံ — Classic", en: "Mode image — Classic", fallback: modeClassicArt, round: false },
                  { slot: "mode_brawl", my: "Mode ပုံ — Brawl", en: "Mode image — Brawl", fallback: modeBrawlArt, round: false },
                  { slot: "role_fighter", my: "Hero ပုံ — Fighter", en: "Hero image — Fighter", fallback: roleFighterArt, round: true },
                  { slot: "role_assassin", my: "Hero ပုံ — Assassin", en: "Hero image — Assassin", fallback: roleAssassinArt, round: true },
                  { slot: "role_mage", my: "Hero ပုံ — Mage", en: "Hero image — Mage", fallback: roleMageArt, round: true },
                  { slot: "role_marksman", my: "Hero ပုံ — Marksman", en: "Hero image — Marksman", fallback: roleMarksmanArt, round: true },
                ] as const).map((row) => {
                  const url = settings[`wizard_art_${row.slot}` as keyof Settings] as unknown as string;
                  return (
                    <div key={row.slot} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <p className="font-bold">{L(lang, row.my, row.en)} {url
                        ? <span className="text-[11px] font-normal text-emerald-300">{L(lang, "(ကိုယ်ပိုင် ပုံ သုံးနေသည်)", "(custom image)")}</span>
                        : <span className="text-[11px] font-normal text-[var(--dim)]">{L(lang, "(default)", "(default)")}</span>}
                      </p>
                      {row.round ? (
                        <FitImg src={url || row.fallback} alt={`${L(lang, row.my, row.en)} preview`} frameClassName="mt-1.5 h-24 w-24 rounded-full border border-[var(--border)]" />
                      ) : (
                        <FitImg src={url || row.fallback} alt={`${L(lang, row.my, row.en)} preview`} frameClassName="mt-1.5 h-24 w-full rounded-lg border border-[var(--border)]" />
                      )}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <label className={`${btnGhost} cursor-pointer`}>
                          {wizardArtBusy === row.slot ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "ပုံ တင်/ပြောင်း", "Upload / change")}
                          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={wizardArtBusy !== ""}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (!f) return;
                              const verr = validateImageFile(f, lang);
                              if (verr) { setMsg(verr); return; }
                              setWizardArtBusy(row.slot);
                              wizardArtMut.mutate({ slot: row.slot, file: f });
                            }} />
                        </label>
                        {url && (
                          <button type="button" className={btnDanger} disabled={wizardArtDelMut.isPending}
                            onClick={() => wizardArtDelMut.mutate(row.slot)}>
                            {L(lang, "ဖျက် — မူရင်း ပြန်သုံး", "Remove — use default")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">🏠 {L(lang, "Home ပုံများ (ခေါင်းစီး + Tile ၆ ခု)", "Home images (header + 6 tiles)")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Home စာမျက်နှာရဲ့ နောက်ခံပုံနဲ့ Tile ၆ ခုရဲ့ ပုံတွေကို ဒီကနေ ပြောင်းနိုင်ပါတယ် (JPG/PNG/WebP, အများဆုံး 3MB)။ ပုံ မတင်ထားရင် မူရင်း (default) ပုံကို ပြပါတယ်။ ပြောင်းတာက security confirmation လိုပါတယ်။", "Change the Home background and the six tile images here (JPG/PNG/WebP, max 3MB). A slot without an upload shows its built-in default image. Changing needs the security confirmation.")}
              </p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {([
                  { slot: "header", my: "Home နောက်ခံပုံ (Header)", en: "Home background (header)", fallback: homeWallpaperArt },
                  { slot: "tile_challenge", my: "Tile ပုံ — စိန်ခေါ်ပွဲ", en: "Tile image — Challenge", fallback: tileChallengeArt },
                  { slot: "tile_tournament", my: "Tile ပုံ — ပြိုင်ပွဲကြီး", en: "Tile image — Tournament", fallback: tileTournamentArt },
                  { slot: "tile_leaderboard", my: "Tile ပုံ — Leaderboard", en: "Tile image — Leaderboard", fallback: tileLeaderboardArt },
                  { slot: "tile_diamond", my: "Tile ပုံ — Diamond ဆိုင်", en: "Tile image — Diamond Shop", fallback: tileDiamondArt },
                  { slot: "tile_wallet", my: "Tile ပုံ — ပိုက်ဆံအိတ်", en: "Tile image — Wallet", fallback: tileWalletArt },
                  { slot: "tile_team", my: "Tile ပုံ — အဖွဲ့", en: "Tile image — Team", fallback: tileTeamArt },
                ] as const).map((row) => {
                  const url = settings[`home_art_${row.slot}` as keyof Settings] as unknown as string;
                  return (
                    <div key={row.slot} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <p className="font-bold">{L(lang, row.my, row.en)} {url
                        ? <span className="text-[11px] font-normal text-emerald-300">{L(lang, "(ကိုယ်ပိုင် ပုံ သုံးနေသည်)", "(custom image)")}</span>
                        : <span className="text-[11px] font-normal text-[var(--dim)]">{L(lang, "(default)", "(default)")}</span>}
                      </p>
                      <FitImg src={url || row.fallback} alt={`${L(lang, row.my, row.en)} preview`} frameClassName="mt-1.5 h-24 w-full rounded-lg border border-[var(--border)]" />
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <label className={`${btnGhost} cursor-pointer`}>
                          {homeArtBusy === row.slot ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "ပုံ တင်/ပြောင်း", "Upload / change")}
                          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={homeArtBusy !== ""}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (!f) return;
                              const verr = validateImageFile(f, lang);
                              if (verr) { setMsg(verr); return; }
                              setHomeArtBusy(row.slot);
                              homeArtMut.mutate({ slot: row.slot, file: f });
                            }} />
                        </label>
                        {url && (
                          <button type="button" className={btnDanger} disabled={homeArtDelMut.isPending}
                            onClick={() => homeArtDelMut.mutate(row.slot)}>
                            {L(lang, "ဖျက် — မူရင်း ပြန်သုံး", "Remove — use default")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">📄 {L(lang, "အခြား Page ပုံများ + Leaderboard ဘောင်", "Other page images + leaderboard frame")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "စိန်ခေါ်ပွဲ အခန်း, ပြိုင်ပွဲကြီး, Diamond ဆိုင်, ပိုက်ဆံအိတ်, Chat, Leaderboard စာမျက်နှာတွေရဲ့ နောက်ခံပုံနဲ့ banner ပုံတွေကို ဒီကနေ ပြောင်းနိုင်ပါတယ် (JPG/PNG/WebP, အများဆုံး 3MB)။ ပုံ မတင်ထားရင် မူရင်း (default) ပုံကို ပြပါတယ်။ Leaderboard ဘောင်ရဲ့ အရောင်နဲ့ နောက်ခံပုံကိုလည်း ဒီကနေ ပြောင်းနိုင်ပါတယ်။ ပြောင်းတာက security confirmation လိုပါတယ်။", "Change the background and banner images of the challenge room, tournament, Diamond shop, wallet, chat and leaderboard pages here (JPG/PNG/WebP, max 3MB). A slot without an upload shows its built-in default image. The leaderboard board's frame color and background image can also be changed here. Changing needs the security confirmation.")}
              </p>
              <div className="mt-2 grid gap-3 sm:grid-cols-2">
                {([
                  { slot: "challenge_bg", my: "စိန်ခေါ်ပွဲ အခန်း နောက်ခံပုံ", en: "Challenge room background", fallback: wallVsArt },
                  { slot: "tournament_bg", my: "ပြိုင်ပွဲကြီး စာမျက်နှာ နောက်ခံပုံ", en: "Tournament page background", fallback: wallTrophyArt },
                  { slot: "diamond_banner", my: "Diamond ဆိုင် banner ပုံ", en: "Diamond shop banner", fallback: bannerDiamondArt },
                  { slot: "diamond_bg", my: "Diamond ဆိုင် နောက်ခံပုံ", en: "Diamond shop background", fallback: wallCrystalArt },
                  { slot: "wallet_bg", my: "ပိုက်ဆံအိတ် စာမျက်နှာ နောက်ခံပုံ", en: "Wallet page background", fallback: wallGateArt },
                  { slot: "chat_bg", my: "Chat စာမျက်နှာ နောက်ခံပုံ", en: "Chat page background", fallback: wallCastleArt },
                  { slot: "leaderboard_bg", my: "Leaderboard နောက်ခံပုံ", en: "Leaderboard background", fallback: hero1 },
                  { slot: "leaderboard_frame_bg", my: "Leaderboard ဘောင် နောက်ခံပုံ", en: "Leaderboard frame background", fallback: "" },
                ] as const).map((row) => {
                  const url = settings[`page_art_${row.slot}` as keyof Settings] as unknown as string;
                  return (
                    <div key={row.slot} className="rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                      <p className="font-bold">{L(lang, row.my, row.en)} {url
                        ? <span className="text-[11px] font-normal text-emerald-300">{L(lang, "(ကိုယ်ပိုင် ပုံ သုံးနေသည်)", "(custom image)")}</span>
                        : <span className="text-[11px] font-normal text-[var(--dim)]">{L(lang, "(default)", "(default)")}</span>}
                      </p>
                      {url || row.fallback ? (
                        <FitImg src={url || row.fallback} alt={`${L(lang, row.my, row.en)} preview`} frameClassName="mt-1.5 h-24 w-full rounded-lg border border-[var(--border)]" />
                      ) : (
                        <p className="mt-1.5 text-[11px] text-[var(--dim)]">{L(lang, "ပုံ မရှိသေး — မူရင်း ဘောင် အတိုင်း ပြပါတယ်", "No image — default frame")}</p>
                      )}
                      <div className="mt-1.5 flex flex-wrap gap-1.5">
                        <label className={`${btnGhost} cursor-pointer`}>
                          {pageArtBusy === row.slot ? L(lang, "တင်နေသည်…", "Uploading…") : L(lang, "ပုံ တင်/ပြောင်း", "Upload / change")}
                          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={pageArtBusy !== ""}
                            onChange={(e) => {
                              const f = e.target.files?.[0];
                              e.target.value = "";
                              if (!f) return;
                              const verr = validateImageFile(f, lang);
                              if (verr) { setMsg(verr); return; }
                              setPageArtBusy(row.slot);
                              pageArtMut.mutate({ slot: row.slot, file: f });
                            }} />
                        </label>
                        {url && (
                          <button type="button" className={btnDanger} disabled={pageArtDelMut.isPending}
                            onClick={() => pageArtDelMut.mutate(row.slot)}>
                            {L(lang, "ဖျက် — မူရင်း ပြန်သုံး", "Remove — use default")}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] p-2.5">
                <p className="font-bold">{L(lang, "Leaderboard ဘောင် အရောင်", "Leaderboard frame color")}</p>
                <p className="mt-1 text-[11px] text-[var(--dim)]">
                  {L(lang, "ဘောင်ရဲ့ အရောင် (#rrggbb ပုံစံ, ဥပမာ #e9c767)။ ဗလာ ထားရင် မူရင်း ဘောင် အရောင် ပြန်သုံးပါမယ်။", "Frame color in #rrggbb form (e.g. #e9c767). Leave empty to use the default frame color.")}
                </p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <input aria-label="Leaderboard frame color" {...FIELDS.setLeaderboardFrameColor.color} className={`${inputCls} w-32`} value={frameColorDraft}
                    onChange={(e) => setFrameColorDraft(e.target.value)}
                    placeholder="#e9c767" />
                  {settings.leaderboard_frame_color && (
                    <span className="inline-block h-6 w-6 rounded-full border border-[var(--border)]" style={{ backgroundColor: settings.leaderboard_frame_color }} />
                  )}
                  <button type="button" className={btnPrimary} disabled={frameColorMut.isPending}
                    onClick={() => {
                      const c = frameColorDraft.trim();
                      if (c !== "" && !/^#[0-9a-fA-F]{6}$/.test(c)) { setMsg(L(lang, "အရောင် ပုံစံ မမှန်ပါ — #rrggbb ပုံစံနဲ့ ထည့်ပါ (ဥပမာ #e9c767)", "Invalid color — use #rrggbb form (e.g. #e9c767)")); return; }
                      frameColorMut.mutate(c);
                    }}>
                    {L(lang, "အရောင် သိမ်းမည်", "Save color")}
                  </button>
                  {settings.leaderboard_frame_color && (
                    <button type="button" className={btnGhost} disabled={frameColorMut.isPending}
                      onClick={() => { setFrameColorDraft(""); frameColorMut.mutate(""); }}>
                      {L(lang, "မူရင်း ပြန်သုံး", "Use default")}
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className={cardCls}>
              <p className="font-bold">📋 {L(lang, "ပုံသေ Rules (Mode × Size အလိုက်)", "Fixed rules (per mode × size)")}</p>
              <p className="mt-1 text-[11px] text-[var(--dim)]">
                {L(lang, "Challenge ဆောက်ရင် mode နဲ့ team size အလိုက် ကိုက်ညီတဲ့ set ကို server က အလိုအလျောက် တံဆိပ်ခတ် ထည့်ပါတယ် — player တွေ ပြောင်း/ထည့် လို့ လုံးဝ မရပါ။ ဒီကနေ ပြင်/တိုး/ဖြုတ် တာက Owner/Admin လုပ်နိုင်ပါတယ်။ Classic 4–5 list ကိုတော့ Tournament ဆောက်ရာမှာ ရွေးသုံးနိုင်ပါတယ်။ ⚠️ ဒီက ပြင်လိုက်ရင် အသစ် ဆောက်မယ့် challenge တွေမှာပဲ အကျုံးဝင်ပါတယ် — ဆောက်ပြီးသား match တွေက သူတို့ တံဆိပ်ခတ်ထားတဲ့ မူရင်း စည်းကမ်းအတိုင်းပဲ ဆက်ရှိနေပါမယ်။", "When a challenge is created, the server stamps the set matching its mode and team size — players can never change or add rules. Owner/Admin edit them here. The Classic 4–5 list also serves as the pick-list when creating tournaments. ⚠️ Edits here apply to newly created challenges only — matches already created keep the rules that were stamped on them.")}
              </p>
              <div className="mt-2 grid gap-4">
                {FIXED_RULE_SECTIONS.map((sec) => {
                  const list = fixedRuleLists[sec.id];
                  const draft = newFixedRule[sec.id] ?? "";
                  const setList = (next: string[]) => setFixedRuleLists((prev) => ({ ...prev, [sec.id]: next }));
                  return (
                    <div key={sec.id} className="grid gap-1.5">
                      <p className="font-bold">{sec.icon} {L(lang, sec.my, sec.en)}</p>
                      {list.map((r, i) => (
                        <div key={`${r}-${i}`} className="flex items-center gap-2 rounded-lg bg-[var(--surface-alt)] px-2.5 py-1.5">
                          <span className="min-w-0 flex-1">{r}</span>
                          <button type="button" className={btnDanger}
                            onClick={() => setList(list.filter((_, j) => j !== i))}>
                            {L(lang, "ဖျက်", "Remove")}
                          </button>
                        </div>
                      ))}
                      {list.length === 0 && <p className="text-[var(--dim)]">{L(lang, "စည်းကမ်း မရှိသေးပါ", "No rules yet")}</p>}
                      <div className="flex gap-1.5">
                        <input aria-label={`New rule for ${sec.id}`} className={inputCls} value={draft}
                          onChange={(e) => setNewFixedRule((prev) => ({ ...prev, [sec.id]: e.target.value }))}
                          placeholder={L(lang, "စည်းကမ်း အသစ် ရေးပါ", "Write a new rule")} />
                        <button type="button" className={btnGhost} disabled={!draft.trim()}
                          onClick={() => { setList([...list, draft.trim()]); setNewFixedRule((prev) => ({ ...prev, [sec.id]: "" })); }}>
                          + {L(lang, "ထည့်", "Add")}
                        </button>
                      </div>
                      <button type="button" className={btnPrimary} disabled={updMut.isPending}
                        onClick={() => updMut.mutate({ [sec.key]: JSON.stringify(list) })}>
                        {L(lang, "ဒီ set ကို သိမ်းမည်", "Save this set")}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {sec === "system" && (
          <div className="mt-3 grid gap-3">
            {isOwnerUser && (
            <div className={cardCls}>
              <p className="font-bold">🚨 {L(lang, "Maintenance / Emergency", "Maintenance / emergency mode")}</p>
              <p className="mt-1 text-[12px] text-[var(--dim)]">
                {L(lang, "Emergency mode ဆိုရင် match အသစ်၊ challenge အသစ်၊ coin ဝယ်တာ အားလုံး ရပ်ပါတယ်။ Maintenance ဆိုရင် player အားလုံး အတွက် သတိပေးစာ ပြပါတယ် (Owner ကတော့ ဆက်သုံးလို့ ရပါတယ်)။", "Emergency mode stops new matches, challenges and coin purchases. Maintenance shows a notice to everyone (the Owner can still use the app).")}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={btnGhost} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({ maintenance: settings.maintenance ? "" : "1" })}>
                  {settings.maintenance ? L(lang, "Maintenance ပိတ်မည်", "Turn maintenance OFF") : L(lang, "Maintenance ဖွင့်မည်", "Turn maintenance ON")}
                </button>
                <button type="button" className={btnDanger} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({ emergency: settings.emergency ? "" : "1" })}>
                  {settings.emergency ? L(lang, "Emergency ပိတ်မည်", "Turn emergency OFF") : L(lang, "🚨 Emergency ဖွင့်မည်", "🚨 Turn emergency ON")}
                </button>
              </div>
            </div>
            )}

            <div className={cardCls}>
              <p className="font-bold">🔗 {L(lang, "Integrations — Google + Telegram", "Integrations — Google + Telegram")}</p>
              <p className="mt-1 text-[12px] text-[var(--dim)]">
                {L(lang, "Fixed Admin Gmail:", "Fixed admin Gmail:")} <b>{admin.data?.settings.fixed_admin_email || settings.fixed_admin_email}</b> — {L(lang, "ဒီ Gmail နဲ့ Google login ဝင်သူကပဲ Owner ဖြစ်ပါတယ်။ ပြောင်းလို့ မရပါ။", "only a Google login with this Gmail is Owner. It cannot be changed.")}
              </p>
              <p className="mt-1 text-[12px]">
                {settings.google_setup_state === "confirmed"
                  ? L(lang, "Google setup: ✅ Confirmed — Owner အကောင့် ရှိပါပြီ။", "Google setup: ✅ Confirmed — the Owner account exists.")
                  : settings.google_setup_state === "pending"
                    ? L(lang, "Google setup: ⏳ Pending — Owner က fixed Gmail နဲ့ login ဝင်ပြီး အတည်ပြုရန် ကျန်နေပါတယ်။", "Google setup: ⏳ Pending — waiting for the Owner to sign in with the fixed Gmail.")
                    : settings.google_setup_state === "rejected"
                      ? L(lang, "Google setup: ❌ ပယ်လိုက်ပါတယ် — pre-Owner setup window ကနေ Client ID ပြန်တင်လို့ ရပါတယ်။", "Google setup: ❌ Rejected — the Client ID can be submitted again from the pre-Owner setup window.")
                      : L(lang, "Google setup: မစသေးပါ", "Google setup: not started")}
              </p>
              <div className="mt-2 grid gap-2">
                {isOwnerUser && (
                  <>
                    <label className="block">
                      <span className="text-[var(--dim)]">{L(lang, "Google Client ID (Web OAuth) — Client Secret မလိုပါ", "Google Client ID (Web OAuth) — no Client Secret needed")}</span>
                      <input aria-label="Google Client ID" className={inputCls} value={googleClientId} onChange={(e) => setGoogleClientId(e.target.value)} placeholder="xxxxx.apps.googleusercontent.com" />
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={googleEnabledUi} onChange={(e) => setGoogleEnabledUi(e.target.checked)} />
                      <span>{L(lang, "Google login ခလုတ် ဖွင့်မည်", "Enable the Google sign-in button")}</span>
                    </label>
                    <button type="button" className={btnPrimary} disabled={updMut.isPending}
                      onClick={() => updMut.mutate({ google_client_id: googleClientId, google_enabled: googleEnabledUi ? "1" : "" })}>
                      {L(lang, "Google settings သိမ်းမည် (confirmation လိုပါတယ်)", "Save Google settings (confirmation required)")}
                    </button>
                  </>
                )}
                <hr className="border-[var(--border)]" />
                <p className="text-[12px] text-[var(--dim)]">
                  {L(lang, "Telegram Bot Token ကို chat မှာ မပို့ပါနဲ့ — ဒီနေရာမှာပဲ ရိုက်ထည့်ပါ။ Token က အခြား ဘယ်မှာမှ ပြန်မပြပါ (သိမ်းထားရင် •••• ပဲ ပြပါတယ်)။ Telegram ဖွင့်ထားရင် ငွေဖြည့်/ငွေထုတ် တောင်းဆိုချက်တွေကို screenshot နဲ့တကွ ပို့ပြီး ✅/❌ ခလုတ်နဲ့ ဆုံးဖြတ်လို့ ရပါတယ်။", "Never send the Bot Token in chat — paste it here only. It is never shown again (only ••••). With Telegram on, top-up/withdrawal requests arrive with the screenshot and ✅/❌ decision buttons.")}
                </p>
                {isOwnerUser && (
                  <>
                    <input aria-label="Telegram bot username" className={inputCls} value={tgBot} onChange={(e) => setTgBot(e.target.value)} placeholder="@YourBot" />
                    <input aria-label="Telegram Bot Token" type="password" autoComplete="off" className={inputCls} value={tgToken}
                      onChange={(e) => setTgToken(e.target.value)}
                      placeholder="Bot Token (BotFather က ရတာ — ပြောင်းချင်မှ အသစ် ရိုက်ပါ)" />
                    <input aria-label="Telegram chat id" className={inputCls} value={tgChatId} onChange={(e) => setTgChatId(e.target.value)} placeholder={L(lang, "Telegram chat ID (admin group/ကိုယ်ပိုင် chat)", "Telegram chat ID")} />
                    <button type="button" className={btnPrimary} disabled={updMut.isPending}
                      onClick={() => updMut.mutate({ telegram_bot: tgBot, telegram_chat_id: tgChatId, ...(tgToken.trim() ? { telegram_bot_token: tgToken.trim() } : {}) })}>
                      {L(lang, "Telegram သိမ်းမည် (confirmation လိုပါတယ်)", "Save Telegram (confirmation required)")}
                    </button>
                  </>
                )}
                <hr className="border-[var(--border)]" />
                <p className="text-[12px] text-[var(--dim)]">
                  {L(lang, "📣 Telegram Channel link — ဒီ link ကို ထည့်ထားရင် app ထိပ်ဆုံး coin balance ဘေးမှာ \"📣 Channel Join ရန်\" ခလုတ် ပေါ်ပြီး နှိပ်ရင် channel ထဲ တန်းရောက်ပါမယ်။ မထည့်ရသေးရင် ခလုတ် မပေါ်ပါ။ https:// နဲ့ စတဲ့ link အပြည့်ပဲ ရပါတယ် (ဥပမာ https://t.me/yourchannel)။", "📣 Telegram channel link — when set, a \"📣 Channel Join\" button appears next to the coin balance in the app header and opens the channel. Empty = no button. Must be a full https:// link (e.g. https://t.me/yourchannel).")}
                </p>
                <input aria-label="Telegram channel URL" className={inputCls} value={tgChannelUrl} onChange={(e) => setTgChannelUrl(e.target.value)} placeholder="https://t.me/yourchannel" />
                <button type="button" className={btnPrimary} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({ telegram_channel_url: tgChannelUrl.trim() })}>
                  {L(lang, "Channel link သိမ်းမည်", "Save channel link")}
                </button>
                <hr className="border-[var(--border)]" />
                <p className="font-bold">🛟 {L(lang, "MLBB အကောင့်ပြန်ရယူရေး အကူအညီ စာမျက်နှာ", "MLBB Account Recovery page")}</p>
                <p className="text-[12px] text-[var(--dim)]">
                  {L(lang, "More စာမျက်နှာမှာ 'အကောင့်ပြန်ရယူရေး အကူအညီ' menu ပေါ်ပြီး Telegram ခလုတ်က ဒီ username ဆီ ချိတ်ပါတယ်။ ပိတ်ထားရင် menu နဲ့ စာမျက်နှာ လုံးဝ မပေါ်ပါ။ Username က @ မပါဘဲ ၅–၃၂ လုံး (အက္ခရာ/ဂဏန်း/underscore) ဖြစ်ရပါမယ်။", "Shows the 'Account Recovery help' entry on the More page; its Telegram button links to this username. Off = entry and page fully hidden. Username: 5–32 chars, letters/digits/underscore, no @.")}
                </p>
                <label className="flex items-center gap-2">
                  <input aria-label="Recovery page enabled" type="checkbox" checked={recoveryOn} onChange={(e) => setRecoveryOn(e.target.checked)} />
                  <span>{L(lang, "စာမျက်နှာ ဖွင့်ထားမယ်", "Page enabled")}</span>
                </label>
                <input aria-label="Recovery Telegram username" className={inputCls} value={recoveryUser} onChange={(e) => setRecoveryUser(e.target.value)} placeholder="Truelovesjejek" />
                <button type="button" className={btnPrimary} disabled={updMut.isPending}
                  onClick={() => updMut.mutate({ recovery_enabled: recoveryOn ? "1" : "0", recovery_telegram_username: recoveryUser.trim() })}>
                  {L(lang, "Recovery သိမ်းမည်", "Save Recovery settings")}
                </button>
                <hr className="border-[var(--border)]" />
                <p className="text-[12px] text-[var(--dim)]">
                  {L(lang, "🎙️ Voice TURN relay — ဖုန်း mobile data (carrier NAT) နှစ်လုံး အသံ ချိတ်နိုင်ဖို့ TURN server လိုပါတယ်။ ကိုယ်ပိုင် coturn server သုံးရင် REST secret ကို ဦးစားပေး သုံးပါတယ် (အချိန်အကန့်အသတ်နဲ့ credential အသစ် ထုတ်ပေးလို့ ပိုလုံခြုံပါတယ်) — server ရဲ့ static-auth-secret ကို TURN REST secret အကွက်မှာ ထည့်ပါ။ REST secret မရှိရင် TURN service (ဥပမာ Metered / Cloudflare TURN) က ရတဲ့ URL, username, credential ကို ထည့်ပါ။ Credential/secret ကို ဘယ်မှာမှ ပြန်မပြပါ — match ထဲက ကစားသမား ၂ ယောက်ဆီကိုသာ ပို့ပါတယ်။", "🎙️ Voice TURN relay — two phones on mobile data (carrier NAT) need a TURN relay to hear each other. With your own coturn server, the REST secret is preferred (it issues short-lived credentials, which is safer) — paste the server's static-auth-secret into the TURN REST secret field. Without one, paste the URL, username and credential from a TURN service (e.g. Metered / Cloudflare TURN). The credential/secret is never shown again — it is sent only to the two players inside a match room.")}
                </p>
                {isOwnerUser && (
                  <>
                    <input aria-label="TURN server URL" className={inputCls} value={turnUrl} onChange={(e) => setTurnUrl(e.target.value)} placeholder="turn:global.relay.metered.ca:443" />
                    <input aria-label="TURN username" className={inputCls} value={turnUser} onChange={(e) => setTurnUser(e.target.value)} placeholder={L(lang, "TURN username (ပြောင်းချင်မှ အသစ် ရိုက်ပါ)", "TURN username (type a new one only to change)")} />
                    <input aria-label="TURN credential" type="password" autoComplete="off" className={inputCls} value={turnCred}
                      onChange={(e) => setTurnCred(e.target.value)}
                      placeholder={L(lang, "TURN credential (ပြောင်းချင်မှ အသစ် ရိုက်ပါ)", "TURN credential (type a new one only to change)")} />
                    <input aria-label="TURN REST secret" type="password" autoComplete="off" className={inputCls} value={turnRestSecret}
                      onChange={(e) => setTurnRestSecret(e.target.value)}
                      placeholder={L(lang, "TURN REST secret (ပြောင်းချင်မှ အသစ် ရိုက်ပါ)", "TURN REST secret (type a new one only to change)")} />
                    <button type="button" className={btnPrimary} disabled={updMut.isPending}
                      onClick={() => updMut.mutate({ turn_url: turnUrl.trim(), ...(turnUser.trim() ? { turn_username: turnUser.trim() } : {}), ...(turnCred.trim() ? { turn_credential: turnCred.trim() } : {}), ...(turnRestSecret.trim() ? { turn_rest_secret: turnRestSecret.trim() } : {}) })}>
                      {L(lang, "TURN သိမ်းမည် (confirmation လိုပါတယ်)", "Save TURN (confirmation required)")}
                    </button>
                    <button type="button" className={btnDanger} disabled={updMut.isPending}
                      onClick={() => updMut.mutate({ turn_username: "", turn_credential: "" })}>
                      {L(lang, "Static username/credential ရှင်းမည် (REST secret သိမ်းပြီးမှသာ နှိပ်ပါ)", "Clear static username/credential (only after the REST secret is saved)")}
                    </button>
                    <span className="text-[11px] text-[var(--dim)]">
                      {L(lang, "⚠️ သတိ — static pair ကို ရှင်းပြီးရင် REST secret တစ်ခုတည်းနဲ့ပဲ TURN အလုပ်လုပ်ပါမယ်။ REST secret ကို အရင် သိမ်းပြီးမှ ဒီခလုတ်ကို နှိပ်ပါ။", "⚠️ Warning — once the static pair is cleared, TURN works only with the REST secret. Save the REST secret first, then press this.")}
                    </span>
                  </>
                )}
                <span className="text-[11px] text-[var(--dim)]">
                  {settings.turn_configured
                    ? L(lang, "TURN ပြင်ဆင်ထားပြီး ✅ — mobile data voice ချိတ်နိုင်ပါပြီ", "TURN configured ✅ — voice can connect on mobile data")
                    : L(lang, "TURN မရှိသေးပါ — STUN ပဲ ရှိလို့ တချို့ network မှာ voice မချိတ်နိုင်ပါ", "No TURN yet — STUN only, so voice may fail on some networks")}
                </span>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={btnGhost} disabled={!settings.telegram_configured || tgTestMut.isPending}
                    onClick={() => tgTestMut.mutate("test")}>
                    {L(lang, "✉️ စမ်းသပ် မက်ဆေ့ ပို့မည်", "✉️ Send test message")}
                  </button>
                  <button type="button" className={btnGhost} disabled={!settings.telegram_configured || tgTestMut.isPending}
                    onClick={() => tgTestMut.mutate("stats")}>
                    {L(lang, "📊 Stats ပို့မည်", "📊 Send stats")}
                  </button>
                  <span className="self-center text-[11px] text-[var(--dim)]">
                    {settings.telegram_configured
                      ? L(lang, "Telegram ပြင်ဆင်ထားပြီး ✅", "Telegram configured ✅")
                      : L(lang, "Telegram မပြင်ရသေးပါ — Token + Chat ID လိုပါတယ်", "Telegram not configured — token + chat ID needed")}
                  </span>
                </div>
                <textarea aria-label="Telegram announcement" {...FIELDS.telegramPost.text} className={inputCls} rows={2} value={tgText} onChange={(e) => setTgText(e.target.value)}
                  placeholder={L(lang, "Telegram + in-app ကြေညာချက်", "Announcement for Telegram + in-app")} />
                <button type="button" className={btnGhost} disabled={!tgText || tgMut.isPending} onClick={() => tgMut.mutate()}>
                  📣 {L(lang, "ကြေညာချက် ပို့မည် (confirmation လိုပါတယ်)", "Post announcement (confirmation required)")}
                </button>
              </div>
            </div>

            <div className={cardCls} id="admin-2fa-section">
              {/* Batch 51: this card is the Admin PIN card now —
                  Authenticator (TOTP) was removed entirely and the
                  6-digit PIN is the ONLY second factor. First set =
                  security confirmation only; change = confirmation +
                  current PIN. A forgotten PIN has NO self-service
                  reset — Muse clears it server-side on request. */}
              <p className="font-bold">🔢 {L(lang, "Admin PIN", "Admin PIN")}</p>
              <div className="mt-1 grid gap-2">
                {me?.pin_set ? (
                  <p>{L(lang, "PIN သတ်မှတ်ထားပါတယ် ✅ — အရေးကြီး action တွေမှာ PIN (၆ လုံး) ရိုက်ရုံပါပဲ။", "PIN is set ✅ — critical actions take your 6-digit PIN.")}</p>
                ) : (
                  <p className="text-[var(--dim)]">{L(lang, "PIN မသတ်မှတ်ရသေးပါ — PIN မရှိရင် အရေးကြီး action တွေ လုပ်လို့ မရပါ။ အောက်မှာ PIN (၆ လုံး) သတ်မှတ်ပါ။", "No PIN set yet — without one, critical actions are blocked. Set a 6-digit PIN below.")}</p>
                )}
                {(me?.pin_lock_minutes ?? 0) > 0 && (
                  <p className="rounded-lg bg-red-500/15 p-2 font-bold text-red-200">
                    🔒 {L(lang, `PIN lock ကျထားပါတယ် — နောက် ${me?.pin_lock_minutes} မိနစ် ကြာမှ PIN ပြန်သုံးလို့ရပါမယ် (30 မိနစ် စောင့်ရမယ်)။`, `PIN is locked — it unlocks in ${me?.pin_lock_minutes} min (wait the full 30 minutes).`)}
                  </p>
                )}
                <p className="text-[var(--dim)]">{L(lang, "PIN ပထမဆုံး သတ်မှတ်ရန် အပေါ်က Security confirmation ကို ဖွင့်ရုံပါပဲ။ PIN ပြောင်းချင်ရင် confirmation + လက်ရှိ PIN ပါ ထည့်ရပါမယ်။ PIN ၃ ကြိမ် မှားရင် ၃၀ မိနစ် lock ကျပါမယ် — 30 မိနစ် စောင့်ရမယ်, စောစော ပြန်ဖွင့်နည်း မရှိပါ။", "A first PIN set needs only the Security confirmation above. Changing the PIN also needs your current PIN. 3 wrong PIN attempts lock the PIN for 30 minutes — you must wait the 30 minutes; there is no early unlock.")}</p>
                <p className="text-[var(--dim)]">{L(lang, "PIN မေ့သွားရင် Muse ကို ပြော — server ကနေ ပြန်ဖွင့်ပေးမယ် (ကိုယ်တိုင် reset လုပ်နည်း မရှိပါ)။", "Forgot your PIN? Tell Muse — it will be cleared from the server for you (there is no self-service reset).")}</p>
                <div className="flex flex-wrap gap-2">
                  <input aria-label="New admin PIN (6 digits)" inputMode="numeric" maxLength={6} className={`${inputCls} w-32`}
                    value={pinNew} onChange={(e) => setPinNew(e.target.value.replace(/\D/g, ""))} placeholder={L(lang, "PIN အသစ် ၆ လုံး", "New 6-digit PIN")} />
                  {me?.pin_set && (
                    <input aria-label="Current admin PIN (6 digits)" inputMode="numeric" maxLength={6} className={`${inputCls} w-32`}
                      value={pinOld} onChange={(e) => setPinOld(e.target.value.replace(/\D/g, ""))} placeholder={L(lang, "လက်ရှိ PIN ၆ လုံး", "Current 6-digit PIN")} />
                  )}
                  <button type="button" className={btnPrimary} disabled={pinNew.length !== 6 || (me?.pin_set && pinOld.length !== 6) || pinMut.isPending}
                    onClick={() => pinMut.mutate()}>
                    {me?.pin_set ? L(lang, "PIN ပြောင်းမည်", "Change PIN") : L(lang, "PIN သတ်မှတ်မည်", "Set PIN")}
                  </button>
                </div>
                {pinMsg && <p>{pinMsg}</p>}
              </div>
            </div>

            {isOwnerUser && (
            <div className={cardCls}>
              <p className="font-bold">💾 {L(lang, "Backup / Restore", "Backup / restore")}</p>
              <p className="mt-1 text-[12px] text-[var(--dim)]">
                {L(lang, "Export = JSON file download (player အားလုံး၊ match အားလုံး၊ settings — telegram token မပါ)။ Snapshot = code တစ်ခုနဲ့ မှတ်ထားပြီး ဒီနေရာကပဲ ပြန် restore လို့ ရပါတယ် (၅ ခုအထိ သိမ်းပါတယ်)။ Restore က data အားလုံး အစားထိုးပါတယ် — အရမ်း သတိထားပါ။ Backup/restore က confirmation + PIN လိုပါတယ်။", "Export downloads a JSON file (all players, matches, settings — no telegram token). Snapshots are stored under a code and can be restored here (last 5 kept). Restore REPLACES all data — be very careful. Both need confirmation + PIN.")}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                <button type="button" className={btnGhost} disabled={backupMut.isPending} onClick={() => backupMut.mutate("export")}>
                  ⬇️ {L(lang, "Export JSON", "Export JSON")}
                </button>
                <button type="button" className={btnGhost} disabled={backupMut.isPending} onClick={() => backupMut.mutate("snapshot")}>
                  📸 {L(lang, "Snapshot ဆောက်မည်", "Create snapshot")}
                </button>
              </div>
              {(admin.data?.backups ?? []).length > 0 && (
                <div className="mt-2 grid gap-1 text-[12px]">
                  {admin.data!.backups.map((sn) => (
                    <p key={sn.code} className="flex items-center gap-2">
                      <span className="font-mono font-bold">{sn.code}</span>
                      <span className="text-[var(--dim)]">{fmtDate(sn.created_at)} • {(sn.size_bytes / 1024).toFixed(1)} KB</span>
                    </p>
                  ))}
                </div>
              )}
              <div className="mt-3 grid gap-2">
                <input aria-label="Snapshot code to restore" className={inputCls} value={restoreCode} onChange={(e) => setRestoreCode(e.target.value)}
                  placeholder={L(lang, "Snapshot code (ဒီကပဲ restore ရန်)", "Snapshot code (restore from here)")} />
                <textarea aria-label="Backup JSON to restore" {...FIELDS.backupAction.payload_in} className={inputCls} rows={3} value={restoreText} onChange={(e) => setRestoreText(e.target.value)}
                  placeholder={L(lang, "ဒါမှမဟုတ် backup JSON ကို ဒီမှာ paste ထည့်ပါ", "…or paste a backup JSON here")} />
                <button type="button" className={btnDanger} disabled={(!restoreCode && !restoreText) || restoreMut.isPending} onClick={() => restoreMut.mutate()}>
                  ⚠️ {L(lang, "Restore လုပ်မည် (data အားလုံး အစားထိုးပါမယ်)", "Restore (replaces ALL data)")}
                </button>
              </div>
            </div>
            )}

            <div className={cardCls}>
              <p className="font-bold">📜 {L(lang, "Activity log (နောက်ဆုံး ၄၀)", "Activity log (last 40)")}</p>
              <div className="mt-2 grid max-h-64 gap-1 overflow-auto text-[12px]">
                {(admin.data?.activity ?? []).map((a, i) => (
                  <p key={i} className="rounded-lg bg-[var(--surface-alt)] p-1.5">
                    <span className="text-[var(--dim)]">{fmtDate(a.created_at)}</span> • <b>{a.actor}</b> — {a.action}
                  </p>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}


/* ---------- Batch 27 (Job 1): MLBB Account Recovery page ----------
 * Fixed Myanmar copy (user-dictated, shown as-is in both language modes).
 * Guidance only: NO form, NO inputs, NO uploads — passwords/OTP/codes are
 * never requested or stored. The Telegram target comes from ONE config
 * point: the bootstrap recovery.username (Admin → Integrations). */
const RECOVERY_CHECKLIST = [
  "Game ID နှင့် Server ID",
  "ဂိမ်းအတွင်းသုံးသောအမည် — IGN",
  "အကောင့်စဖွင့်ခဲ့သည့် ရက် သို့မဟုတ် ခန့်မှန်းကာလ",
  "နောက်ဆုံးကစားခဲ့သည့်ရက်နှင့် ဝင်ခဲ့သည့်အချိန်",
  "ယခင်အသုံးပြုခဲ့သော ဖုန်းမော်ဒယ်",
  "Facebook / Google / Moonton စသည့် ချိတ်ဆက်ထားသော Platform အမျိုးအစား",
  "Diamond ဝယ်ယူပြေစာ ရှိ၊ မရှိ",
  "အကောင့်ဝင်မရတော့သည့် အကြောင်းအရင်း",
];
function RecoverySection({ username }: { username: string }) {
  return (
    <div className="pb-24">
      <div className={cardCls}>
        <p className="text-lg font-black text-[#f3d27a]">MLBB အကောင့်ပြန်ရယူရေး အကူအညီ</p>
        <p className="mt-2 leading-relaxed">
          အကောင့်အခိုးခံရခြင်း၊ Password မေ့ခြင်း သို့မဟုတ် အကောင့်ဝင်မရခြင်းတို့အတွက် မိမိပိုင်အကောင့်ကို ပြန်ရယူနိုင်ရန် လမ်းညွှန်ကူညီပေးပါသည်။ အကောင့်ပြန်ရမည်ဟု အာမခံခြင်းမရှိပါ။
        </p>
      </div>
      <div className={`${cardCls} mt-3`}>
        <p className="font-bold">လိုအပ်နိုင်သော အချက်အလက်များ</p>
        <ul className="mt-2 grid gap-1.5">
          {RECOVERY_CHECKLIST.map((item) => (
            <li key={item} className="flex items-start gap-2">
              <span aria-hidden="true" className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border border-[#e9c767]/70 text-[10px] text-[#f3d27a]">✓</span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-3 rounded-2xl border border-rose-400/60 bg-rose-500/15 p-3">
        <p className="font-bold text-rose-200">⚠️ လုံခြုံရေး သတိပေးချက်</p>
        <p className="mt-1 leading-relaxed text-rose-100">
          Password၊ OTP နှင့် Verification Code များကို မည်သူ့ကိုမျှ မမျှဝေပါနှင့်။ မိမိပိုင်အကောင့်အတွက်သာ အကူအညီတောင်းခံပါ။
        </p>
      </div>
      <p className="mt-3 leading-relaxed text-[var(--dim)]">
        ဝန်ဆောင်ခ၊ ကြာချိန်နှင့် ငွေပြန်အမ်းခြင်းဆိုင်ရာ သတ်မှတ်ချက်များကို ဝန်ဆောင်မှုမယူမီ Telegram မှတစ်ဆင့် မေးမြန်းအတည်ပြုပါ။
      </p>
      <a href={`https://t.me/${username}`} target="_blank" rel="noopener noreferrer"
        className={`${btnPrimary} glow-cyan mt-4 block w-full py-3 text-center text-[15px] font-black`}>
        Telegram မှ ဆက်သွယ်ရန်
      </a>
      <div className="mt-2 flex items-center justify-center gap-2">
        <span className="text-[var(--dim)]">Telegram:</span>
        <CopyBtn value={`@${username}`} label="Telegram username" />
      </div>
    </div>
  );
}

/* ---------- Batch 29 (Legitimacy pack): About / Terms / Privacy / Contact ----------
 * Fixed Myanmar copy, shown as-is in BOTH language modes (same handling
 * as the Batch 27 Recovery page); only the More entry labels follow
 * L(lang, ...). Content states ONLY what is true of the platform today —
 * no company name, registration, address, license, age limit, price or
 * "official" claim is invented. The EN disclaimer is VERBATIM everywhere
 * it appears (here, the More footer and the
 * static /about /terms /privacy /contact pages) and must never be
 * reworded; the Myanmar line may accompany it, never replace it.
 * These views need NO player object. Batch 38: they render only inside
 * the login-gated shell now (the More tab) — the guest RegisterForm
 * footer that also linked them is gone; the static /about /terms
 * /privacy /contact pages remain public as separate files. */
const DISCLAIMER_EN = "Fight for Legendary is an independent platform and is not affiliated with, endorsed by, or connected to Moonton or Mobile Legends: Bang Bang.";
const DISCLAIMER_MY = "Fight for Legendary သည် သီးခြားလွတ်လပ်သော platform တစ်ခုဖြစ်ပြီး Moonton သို့မဟုတ် Mobile Legends: Bang Bang နှင့် ဆက်နွှယ်မှုရှိခြင်း၊ ထောက်ခံအားပေးခံရခြင်း မရှိပါ။";

function LegalDisclaimer({ withMy = false }: { withMy?: boolean }) {
  return (
    <div className={`${cardCls} mt-3`}>
      <p className="text-[12px] leading-relaxed text-slate-200">{DISCLAIMER_EN}</p>
      {withMy && <p className="mt-1 text-[12px] leading-relaxed text-[var(--dim)]">{DISCLAIMER_MY}</p>}
    </div>
  );
}

const ABOUT_STEPS: { t: string; b: string }[] = [
  { t: "အကောင့်ဖွင့်ခြင်း", b: "Google one-tap ဖြင့် သို့မဟုတ် MLBB ID + Server ID ဖြည့်ပြီး form အကောင့်ဖြင့် ဝင်နိုင်သည်။ အကောင့်ဖွင့်ချိန်တွင် in-game name ကို စစ်ဆေးရှာဖွေပြီး တွေ့ရှိသောအမည်ကို အကောင့်အမည်အဖြစ် အသုံးပြုသည်။ Game အကောင့် (MLBB ID + Server ID) တစ်ခုလျှင် app အကောင့် တစ်ခုသာ ဖွင့်နိုင်သည်။" },
  { t: "Coin ဝယ်ခြင်း", b: "App ထဲတွင် ပြထားသော platform ၏ KPay / Wave နံပါတ်များသို့ ကိုယ်တိုင် ငွေလွှဲပြီး ငွေလွှဲပြေစာ screenshot နှင့် ပို့သူအမည်ကို တင်ရသည်။ Admin စစ်ဆေးအတည်ပြုပြီးမှ coin ရောက်သည်။ အလိုအလျောက် payment gateway မရှိပါ။" },
  { t: "ပွဲကစားခြင်း", b: "1v1 Room / Classic / Brawl mode များတွင် 1v1–5v5 ပွဲများ ဖန်တီးနိုင်ပြီး ဝင်ကစားနိုင်သည်။ ပွဲလူပြည့်ချိန်တွင် stake ကို lock လုပ်သည်။ Mode အလိုက် platform fee ကို (ပွဲမဝင်မီ app ထဲတွင် ပြထားသည်) ပိုက်ဆံအိတ် (pot) စုစုပေါင်းမှ နုတ်ပြီး ကျန်ငွေကို အနိုင်ရအသင်း၏ ကစားသူများအကြား အညီအမျှ ခွဲဝေပေးသည်။" },
  { t: "ရလဒ်နှင့် dispute", b: "ပွဲပြီးပါက screenshot သက်သေဖြင့် ရလဒ်တင်ရသည်။ နှစ်ဖက်ရလဒ် တူညီရင် အလိုအလျောက် settle လုပ်သည်။ မတူညီရင် dispute ဖြစ်ပြီး admin က သက်သေကို ကြည့်ရှုစစ်ဆေး၍ ဆုံးဖြတ်သည်။" },
  { t: "ငွေထုတ်ခြင်း", b: "ငွေထုတ်လိုပါက app ထဲမှ တောင်းဆိုရပြီး admin အတည်ပြုပြီးမှ manual နည်းဖြင့် ထုတ်ပေးသည်။" },
];
function AboutSection() {
  return (
    <div className="relative z-10 pb-24">
      <div className={cardCls}>
        <p className="text-lg font-black text-[#f3d27a]">အကြောင်း — Fight for Legendary</p>
        <p className="mt-2 leading-relaxed">
          Fight for Legendary သည် မြန်မာနိုင်ငံမှ Mobile Legends: Bang Bang ကစားသမားများအတွက် community challenge platform တစ်ခုဖြစ်သည်။ ကစားသမားအချင်းချင်း 1v1 မှ 5v5 အထိ coin လောင်းပြီး စိန်ခေါ်ပွဲများ ကစားနိုင်သည်။
        </p>
      </div>
      <div className={`${cardCls} mt-3`}>
        <p className="font-bold text-[#f3d27a]">ဘယ်လို အလုပ်လုပ်သလဲ</p>
        <ol className="mt-2 grid list-decimal gap-2.5 pl-5">
          {ABOUT_STEPS.map((s) => (
            <li key={s.t} className="leading-relaxed"><b>{s.t}</b> — {s.b}</li>
          ))}
        </ol>
      </div>
      <LegalDisclaimer withMy />
    </div>
  );
}

const TERMS_RULES: { t: string; b: string }[] = [
  { t: "အကောင့်တစ်ခုသာ", b: "MLBB ID + Server ID တစ်စုံလျှင် app အကောင့် တစ်ခုသာ ဖွင့်ရမည်။ အကောင့်အများအပြား ဖွင့်ခွင့် မရှိပါ။" },
  { t: "တရားမျှတစွာ ကစားရန်", b: "cheat, hack, script, map hack နှင့် အခြားသူကို ကိုယ်စား ကစားခိုင်းခြင်း (piloting) စသည့် မသမာသော နည်းလမ်းများ လုံးဝ မသုံးရပါ။" },
  { t: "ရလဒ်နှင့် သက်သေ", b: "ပွဲပြီးပါက screenshot သက်သေဖြင့် ရလဒ် အမှန်ကို တင်ရမည်။ Fake screenshot သို့မဟုတ် ရလဒ်အတု တင်ခြင်းကို လိမ်လည်မှုအဖြစ် သတ်မှတ်သည်။" },
  { t: "Ready စည်းကမ်း", b: "တစ်ဖက် Ready လုပ်သည်နှင့် countdown စတင်သည် (admin သတ်မှတ်ထားချိန်၊ လက်ရှိ ၃ မိနစ်)။ နှစ်ဖက်လုံး Ready ဖြစ်ရင် ပွဲ စတင်သည်။ Countdown ကုန်သည်အထိ တစ်ဖက် Ready မဖြစ်ရင် ထို Ready မဖြစ်သောဖက် ရှုံးပြီး သူ၏ stake ကို ပြန်မရပါ။ မည်သူမျှ Ready မလုပ်ခဲ့ရင် သို့မဟုတ် နှစ်ဖက်လုံး အပြည့်အဝ Ready မဖြစ်ခဲ့ရင် ကစားသူအားလုံး stake အပြည့် ပြန်ရသည်။" },
  { t: "သက်သေ သိမ်းဆည်းမှုကာလ", b: "Match history နှင့် ရလဒ် screenshot သက်သေများကို ၇ ရက်သာ ပြသပြီး ထို့နောက် အလိုအလျောက် ဖျက်သည်။ Dispute သို့မဟုတ် report တင်လိုပါက ၇ ရက်အတွင်း တင်ရမည်။ Dashboard ပေါ်ရှိ အနိုင်ရ/ရှုံး အရေအတွက်နှင့် စုစုပေါင်း ကိန်းဂဏန်းများကိုတော့ အမြဲတမ်း သိမ်းထားသည်။" },
  { t: "Report နှင့် ယာယီ ထိန်းထားမှု", b: "ပြီးဆုံးထားသောပွဲ တစ်ပွဲကို report တင်ရင် admin ဆုံးဖြတ်ချက် မချမချင်း report အတင်ခံရသူ၏ ထိုပွဲမှ အနိုင်ရငွေကို ယာယီ ထိန်းထားနိုင်သည် (သူအနိုင်ရခဲ့သော ပမာဏအထိသာ၊ သူ၏ လက်ကျန်ငွေထက် မပိုပါ)။ Report ကို ပယ်ချရင် ထိန်းထားငွေ ပြန်လွတ်ပေးပြီး report မှန်ကန်ကြောင်း အတည်ပြုရင် ထိုငွေကို reporter ထံ လွှဲပေးသည်။" },
  { t: "Fee နှင့် ငွေကြေး လုပ်ငန်းစဉ်", b: "Mode အလိုက် platform fee ကို ပွဲမဝင်မီ app ထဲတွင် ပြထားပြီး pot မှ နုတ်ယူသည်။ Coin ဖြည့်ခြင်းနှင့် ငွေထုတ်ခြင်းများသည် admin စစ်ဆေးအတည်ပြုသော manual လုပ်ငန်းစဉ်များ ဖြစ်သည်။" },
  { t: "Referral", b: "သင် ဖိတ်ခေါ်ထားသော ကစားသူ ပွဲအနိုင်ရပါက ထိုပွဲ၏ platform fee ၏ 1% ကို သင် ရရှိသည်။ ဖိတ်ခေါ်နိုင်သော အရေအတွက် ကန့်သတ်ချက် မရှိပါ။" },
  { t: "Admin ဆုံးဖြတ်ချက်", b: "Dispute များကို admin က သက်သေအပေါ် အခြေခံ၍ ဆုံးဖြတ်ပြီး ထိုဆုံးဖြတ်ချက်သည် platform အတွင်း၌ အပြီးသတ် ဖြစ်သည်။" },
  { t: "ပိတ်ပင်ခြင်း", b: "လိမ်လည်မှု၊ cheat သုံးမှု၊ fake သက်သေ တင်မှု စသည်တို့ တွေ့ရှိရင် အကောင့်ကို ban လုပ်နိုင်သည်။" },
];
function TermsSection() {
  return (
    <div className="relative z-10 pb-24">
      <div className={cardCls}>
        <p className="text-lg font-black text-[#f3d27a]">စည်းကမ်းများ — Fight for Legendary</p>
        <ol className="mt-2 grid list-decimal gap-2.5 pl-5">
          {TERMS_RULES.map((r) => (
            <li key={r.t} className="leading-relaxed"><b>{r.t}</b> — {r.b}</li>
          ))}
        </ol>
      </div>
      <LegalDisclaimer />
    </div>
  );
}

const PRIVACY_STORED = [
  "Profile အချက်အလက် — အမည်၊ MLBB ID / Server ID၊ avatar ပုံ",
  "Match မှတ်တမ်းများနှင့် ရလဒ် screenshot များ",
  "Coin ဖြည့်ချိန်တွင် တင်သော ငွေလွှဲပြေစာ screenshot များ",
  "Friend chat message များ",
  "Google ဖြင့် ဝင်ရောက်ပါက Google မှ ရရှိသော အမည်နှင့် email",
];
function PrivacySection() {
  return (
    <div className="relative z-10 pb-24">
      <div className={cardCls}>
        <p className="text-lg font-black text-[#f3d27a]">ကိုယ်ရေးအချက်အလက် — Fight for Legendary</p>
        <p className="mt-3 font-bold">သိမ်းဆည်းထားသော အချက်အလက်များ</p>
        <ul className="mt-2 grid list-disc gap-1.5 pl-5">
          {PRIVACY_STORED.map((s) => (
            <li key={s} className="leading-relaxed">{s}</li>
          ))}
        </ul>
        <p className="mt-3 font-bold">Admin မြင်နိုင်မှု</p>
        <p className="mt-1 leading-relaxed">Platform လည်ပတ်ရေးနှင့် dispute ဖြေရှင်းရေးအတွက် လိုအပ်သလို admin များက အထက်ပါ အချက်အလက်များကို ကြည့်ရှုစစ်ဆေးနိုင်သည်။ Staff အဆင့်များမှာ Owner / Admin / Moderator / Support တို့ ဖြစ်သည်။</p>
        <p className="mt-3 font-bold">သိမ်းဆည်းမှုကာလ</p>
        <p className="mt-1 leading-relaxed">Match history နှင့် သက်သေ screenshot များ၊ notification များနှင့် ဆုံးဖြတ်ပြီးသား coin ဖြည့်/ထုတ် မှတ်တမ်းများကို ၇ ရက်အကြာတွင် အလိုအလျောက် ဖျက်သည်။ Dashboard ပေါ်ရှိ အနိုင်ရ/ရှုံး အရေအတွက်နှင့် စုစုပေါင်း ကိန်းဂဏန်းများကိုတော့ အမြဲတမ်း သိမ်းထားသည်။</p>
        <p className="mt-3 font-bold">အချက်အလက် ရောင်းချခြင်း မရှိပါ</p>
        <p className="mt-1 leading-relaxed">သင့်အချက်အလက်များကို မည်သည့် ပြင်ပအဖွဲ့အစည်းထံမျှ ရောင်းချခြင်း မရှိပါ။</p>
        <p className="mt-3 font-bold">Google sign-in</p>
        <p className="mt-1 leading-relaxed">Google one-tap ဖြင့် ဝင်ရောက်ရာတွင် သင်၏ Google အမည်နှင့် email ကိုသာ ရယူသည်။ သင်၏ Google password ကို လုံးဝ မရယူပါ၊ မသိမ်းဆည်းပါ။</p>
      </div>
      <LegalDisclaimer />
    </div>
  );
}

function ContactSection({ channelUrl }: { channelUrl?: string }) {
  // Same pattern as the Batch 12 Channel Join button: the Telegram
  // channel button renders ONLY when the public telegram_channel_url
  // setting holds a valid https link; empty setting = no button.
  const showChannel = !!channelUrl && channelUrl.startsWith("https://");
  return (
    <div className="relative z-10 pb-24">
      <div className={cardCls}>
        <p className="text-lg font-black text-[#f3d27a]">ဆက်သွယ်ရန် — Fight for Legendary</p>
        <p className="mt-2 leading-relaxed">
          Fight for Legendary ၏ public community channel မှာ Telegram channel ဖြစ်သည်။ မေးခွန်းများနှင့် ကြေညာချက်များကို ထိုနေရာတွင် ကြည့်နိုင်သည်။
        </p>
        {showChannel && (
          <a href={channelUrl} target="_blank" rel="noreferrer"
            className={`${btnPrimary} glow-cyan mt-4 block w-full py-3 text-center text-[15px] font-black`}>
            📣 Telegram Channel သို့ သွားရန်
          </a>
        )}
      </div>
      <div className={`${cardCls} mt-3`}>
        <p className="font-bold">အခြား အကူအညီများ</p>
        <p className="mt-1 leading-relaxed">အကောင့်ပြန်ရယူရေး အကူအညီ လိုအပ်ပါက More → အကောင့်ပြန်ရယူရေး အကူအညီ စာမျက်နှာတွင် ကြည့်နိုင်သည်။</p>
        <p className="mt-1 leading-relaxed">အခြား ပြဿနာများအတွက် More → အကူအညီ / Support မှ support ticket ပို့နိုင်သည်။</p>
      </div>
      <LegalDisclaimer />
    </div>
  );
}

/* ---------- App shell ---------- */

/* ---------- Batch 54: Hook Duel (🪝 ချိတ်ပစ်ပွဲ) ----------
 * Two modes ONLY (owner 2026-12-24): stake PvP in a lobby (server
 * authoritative — see hook* actions) and free practice vs AI
 * (client-only, no coins). Controls per owner screenshot: RED pad
 * bottom-left = move along your bank, YELLOW pad bottom-right =
 * drag to aim (big dashed arrow) and release to throw. Arena icy design:
 * snow banks, vertical icy river, blue left / orange right. Landscape
 * arena: you/host left bank, opponent right bank, river in middle,
 * first to 3. */
type HookGame = ApiResponse<typeof api, "hookList">["lobbies"][number];
interface HookSt {
  phase: string; round: number; hostY: number; guestY: number;
  hostSeen: number; guestSeen: number;
  hookBy: string; hookX: number; hookY: number; hookTx: number; hookTy: number;
  hookAt: number; resolveAt: number;
  tugBy: string; tugMeter: number; tugEndsAt: number;
  cdHost: number; cdGuest: number; phaseEndsAt: number; msg: string; seq: number;
}
function hookParse(json: string): HookSt {
  const base: HookSt = {
    phase: "aim", round: 1, hostY: 0.5, guestY: 0.5, hostSeen: 0, guestSeen: 0,
    hookBy: "", hookX: 0, hookY: 0, hookTx: 0, hookTy: 0, hookAt: 0, resolveAt: 0,
    tugBy: "", tugMeter: 0, tugEndsAt: 0, cdHost: 0, cdGuest: 0,
    phaseEndsAt: 0, msg: "", seq: 0,
  };
  try { return { ...base, ...(JSON.parse(json || "{}") as Partial<HookSt>) }; }
  catch { return base; }
}
/* Batch 56: Hook Duel latch geometry — IDENTICAL to the server helper
 * in server/src/actions.ts (practice mirror; stake hits stay
 * server-authoritative). The hook latches whenever its swept flight
 * segment, or the live rope segment, comes within the character hit
 * radius of the victim centre — crossing through, grazing the edge, or
 * landing on them all count. Same y*0.62 metric and same 0.085 radius
 * as the old endpoint-only test, so balance does not change. */
const HOOK_HIT_RADIUS = 0.085;
const HOOK_Y_SCALE = 0.62;
function hookSegmentDistance(
  ax: number, ay: number, bx: number, by: number, px: number, py: number,
): number {
  const ay2 = ay * HOOK_Y_SCALE, by2 = by * HOOK_Y_SCALE, py2 = py * HOOK_Y_SCALE;
  const dx = bx - ax, dy = by2 - ay2;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0
    : Math.min(1, Math.max(0, ((px - ax) * dx + (py2 - ay2) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py2 - (ay2 + t * dy));
}
function hookSegmentTouches(
  ax: number, ay: number, bx: number, by: number, px: number, py: number,
): boolean {
  // +1e-9 so a path grazing EXACTLY at the radius edge latches despite
  // floating-point rounding in the y-scaled metric.
  return hookSegmentDistance(ax, ay, bx, by, px, py) <= HOOK_HIT_RADIUS + 1e-9;
}
/** Live rope check (practice mirror of the server check): while the
 *  hook is flying, does the rope segment — thrower position to the
 *  interpolated hook head right now — touch the victim centre? This
 *  is what latches when the victim runs INTO the rope mid-flight. */
function hookRopeTouchesVictim(st: HookSt, nowMs: number): boolean {
  if (st.phase !== "hook_flying" || !st.hookBy) return false;
  const throwerIsHost = st.hookBy === "host";
  const tx = throwerIsHost ? 0.18 : 0.82;
  const ty = throwerIsHost ? st.hostY : st.guestY;
  const vx = throwerIsHost ? 0.82 : 0.18;
  const vy = throwerIsHost ? st.guestY : st.hostY;
  const t = Math.min(1, Math.max(0,
    (nowMs - st.hookAt) / Math.max(1, st.resolveAt - st.hookAt)));
  const headX = st.hookX + (st.hookTx - st.hookX) * t;
  const headY = st.hookY + (st.hookTy - st.hookY) * t;
  return hookSegmentTouches(tx, ty, headX, headY, vx, vy);
}

/* Batch 56: true fullscreen for the Hook arena. Best-effort only —
 * every step is guarded so a browser refusal (no user gesture, iOS
 * Safari on iPhone has no element fullscreen) never blocks or breaks
 * the game; the arena's 100dvh sizing still fills the visible screen
 * there. Entry: requestFullscreen({navigationUI:"hide"}) -> plain
 * requestFullscreen() -> webkitRequestFullscreen, then landscape
 * orientation lock. Exit: orientation unlock + exitFullscreen. */
type HookFsElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};
type HookFsDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};
function hookIsFullscreen(): boolean {
  try {
    const d = document as HookFsDocument;
    return !!(d.fullscreenElement || d.webkitFullscreenElement);
  } catch { return false; }
}
async function hookEnterFullscreen(): Promise<void> {
  try {
    if (!hookIsFullscreen()) {
      const el = document.documentElement as HookFsElement;
      if (typeof el.requestFullscreen === "function") {
        try {
          await el.requestFullscreen(
            { navigationUI: "hide" } as FullscreenOptions);
        } catch {
          await el.requestFullscreen();
        }
      } else if (typeof el.webkitRequestFullscreen === "function") {
        await el.webkitRequestFullscreen();
      }
    }
  } catch { /* fullscreen refused — dvh sizing still fills the screen */ }
  try {
    const orientation = screen.orientation as ScreenOrientation & {
      lock?: (o: string) => Promise<void>;
    };
    if (orientation && typeof orientation.lock === "function")
      await orientation.lock("landscape");
  } catch { /* orientation lock refused — portrait overlay still works */ }
}
function hookExitFullscreen(): void {
  try {
    const orientation = screen.orientation as ScreenOrientation & {
      unlock?: () => void;
    };
    if (orientation && typeof orientation.unlock === "function")
      orientation.unlock();
  } catch { /* ignore */ }
  try {
    const d = document as HookFsDocument;
    if (d.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else if (d.webkitFullscreenElement
      && typeof d.webkitExitFullscreen === "function") {
      void d.webkitExitFullscreen();
    }
  } catch { /* ignore */ }
}

/* Arena design (owner-approved demo, 2026-12-24): landscape full-screen
 * icy arena — snow banks, vertical icy river in the centre, BLUE player
 * on the left bank, ORANGE opponent on the right bank. Twin sticks,
 * never swapped: big semi-transparent RED stick bottom-left = MOVE
 * (ရွှေ့ရန်), big semi-transparent YELLOW stick bottom-right = AIM/HOOK
 * (ချိတ်ပစ်ရန်). Independent multitouch (separate pointer ids), drag
 * yellow = big dashed aim arrow + reticle + power, release = throw,
 * dead-zone release = cancel, 2s cooldown sweep + countdown on yellow.
 * Visuals/controls only — stake escrow, AI practice and settlement are
 * the existing FFL server/client logic, untouched. */
function hookDrawArena(
  cv: HTMLCanvasElement, st: HookSt, mySide: "host" | "guest",
  aim: { angle: number; power: number } | null, nowMs: number,
  hostScore: number, guestScore: number, hostName: string, guestName: string,
) {
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  const W = cv.width, H = cv.height;
  // Batch 56: canvas backing store now matches the real viewport aspect
  // (no fixed 1280x720 stretch). All fixed-pixel constants below scale
  // by s = H/720 so characters stay round and proportions hold at
  // 16:9, 19.5:9, 20:9, 4:3 — positions already use W/H fractions.
  const s = H / 720;
  // Snow banks (pale ice-blue, slightly warmer on the orange side).
  const bank = ctx.createLinearGradient(0, 0, W, 0);
  bank.addColorStop(0, "#bcd9f5"); bank.addColorStop(0.4, "#e8f4ff");
  bank.addColorStop(0.5, "#a5d8f0"); bank.addColorStop(0.6, "#fdf0e2");
  bank.addColorStop(1, "#f3d9bd");
  ctx.fillStyle = bank; ctx.fillRect(0, 0, W, H);
  // Snow drifts.
  ctx.fillStyle = "rgba(255,255,255,0.65)";
  for (const [fx, fy, r] of [[0.1, 0.16, 90], [0.3, 0.9, 110], [0.68, 0.12, 100], [0.9, 0.88, 95], [0.16, 0.72, 70], [0.84, 0.3, 75]] as const) {
    ctx.beginPath(); ctx.ellipse(fx * W, fy * H, r * s, r * 0.32 * s, 0, 0, Math.PI * 2); ctx.fill();
  }
  // Vertical icy river, centre.
  const rx = W * 0.425, rw = W * 0.15;
  const river = ctx.createLinearGradient(rx, 0, rx + rw, 0);
  river.addColorStop(0, "#7cc4e8"); river.addColorStop(0.5, "#2e9fd8"); river.addColorStop(1, "#7cc4e8");
  ctx.fillStyle = river; ctx.fillRect(rx, 0, rw, H);
  ctx.fillStyle = "rgba(255,255,255,0.85)";
  ctx.fillRect(rx - 3 * s, 0, 5 * s, H); ctx.fillRect(rx + rw - 2 * s, 0, 5 * s, H);
  // Drifting ice floes + flow lines.
  for (let i = 0; i < 8; i++) {
    const y = ((i * H) / 8 + (nowMs / 22) % (H / 8)) % (H + 40 * s) - 20 * s;
    const fx = rx + rw * (0.25 + ((i * 37) % 50) / 100);
    ctx.fillStyle = "rgba(240,250,255,0.9)";
    ctx.beginPath(); ctx.ellipse(fx, y, (20 + (i % 3) * 7) * s, (9 + (i % 3) * 3) * s, 0.2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.5)"; ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.moveTo(rx + 8 * s, y + 22 * s);
    ctx.quadraticCurveTo(rx + rw / 2, y + 32 * s, rx + rw - 8 * s, y + 22 * s);
    ctx.stroke();
  }
  // Ice cracks on the banks.
  ctx.strokeStyle = "rgba(90,140,190,0.35)"; ctx.lineWidth = 1.6 * s;
  for (const [fx, fy] of [[0.22, 0.3], [0.34, 0.62], [0.66, 0.45], [0.78, 0.7]] as const) {
    ctx.beginPath();
    ctx.moveTo(fx * W - 26 * s, fy * H); ctx.lineTo(fx * W - 6 * s, fy * H + 8 * s);
    ctx.lineTo(fx * W + 12 * s, fy * H + 2 * s); ctx.lineTo(fx * W + 30 * s, fy * H + 12 * s);
    ctx.stroke();
  }
  // Snowy pine trees at the edges.
  const pine = (x: number, y: number, s: number) => {
    ctx.fillStyle = "#6b4a2b"; ctx.fillRect(x - 3 * s, y, 6 * s, 12 * s);
    for (let i = 0; i < 3; i++) {
      const wdt = (30 - i * 7) * s, top = y - (18 + i * 16) * s;
      ctx.fillStyle = i === 2 ? "#1d5c4d" : "#256f5c";
      ctx.beginPath();
      ctx.moveTo(x - wdt / 2, top + 20 * s); ctx.lineTo(x, top); ctx.lineTo(x + wdt / 2, top + 20 * s);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = "rgba(255,255,255,0.85)";
      ctx.beginPath();
      ctx.moveTo(x - wdt / 5, top + 8 * s); ctx.lineTo(x, top); ctx.lineTo(x + wdt / 5, top + 8 * s);
      ctx.closePath(); ctx.fill();
    }
  };
  pine(W * 0.045, H * 0.24, 1.15 * s); pine(W * 0.09, H * 0.62, 0.9 * s);
  pine(W * 0.955, H * 0.26, 1.15 * s); pine(W * 0.91, H * 0.64, 0.9 * s);
  pine(W * 0.36, H * 0.1, 0.7 * s); pine(W * 0.64, H * 0.92, 0.7 * s);
  // Falling snow (deterministic per flake).
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  for (let i = 0; i < 70; i++) {
    const seed = (i * 2654435761) % 1000;
    const x = ((seed / 1000) * W + Math.sin(nowMs / 900 + i) * 14 * s + W) % W;
    const y = ((seed * 7) % H + nowMs / (14 + (i % 5) * 4)) % H;
    ctx.beginPath(); ctx.arc(x, y, Math.max(1, (1.4 + (i % 3)) * s), 0, Math.PI * 2); ctx.fill();
  }
  const charAt = (x: number, y: number, body: string, dark: string, scarf: string, flip: boolean, shocked: boolean) => {
    const bob = Math.sin(nowMs / 280 + x * 9) * 3 * s;
    const k = H / 540;
    ctx.save(); ctx.translate(x, y + bob); ctx.scale(flip ? -k : k, k);
    ctx.fillStyle = "rgba(30,60,110,0.3)";
    ctx.beginPath(); ctx.ellipse(0, 30, 27, 8, 0, 0, Math.PI * 2); ctx.fill();
    // Hood ears.
    ctx.fillStyle = dark;
    ctx.beginPath(); ctx.moveTo(-17, -19); ctx.lineTo(-24, -40); ctx.lineTo(-4, -28); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(17, -19); ctx.lineTo(24, -40); ctx.lineTo(4, -28); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath(); ctx.arc(-20, -36, 5, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(20, -36, 5, 0, Math.PI * 2); ctx.fill();
    // Body + belly.
    ctx.fillStyle = body;
    ctx.beginPath(); ctx.arc(0, 0, 27, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = dark; ctx.lineWidth = 3; ctx.stroke();
    ctx.fillStyle = "#fff8ec";
    ctx.beginPath(); ctx.ellipse(7, 10, 14, 11, 0, 0, Math.PI * 2); ctx.fill();
    // Scarf.
    ctx.fillStyle = scarf;
    ctx.beginPath(); ctx.ellipse(2, 17, 17, 6, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillRect(-16, 18, 8, 15);
    // Face.
    ctx.fillStyle = "#17233b";
    if (shocked) {
      ctx.beginPath(); ctx.arc(-8, -5, 5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(11, -5, 5, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(4, 7, 4.5, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.beginPath(); ctx.arc(-8, -5, 3.6, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(11, -5, 3.6, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = "#17233b"; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(4, 3, 7, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
    }
    ctx.fillStyle = "rgba(255,140,160,0.65)";
    ctx.beginPath(); ctx.arc(-15, 4, 5, 0, Math.PI * 2); ctx.fill();
    // Hook in hand.
    ctx.strokeStyle = "#e8eef6"; ctx.lineWidth = 4.5; ctx.lineCap = "round";
    ctx.beginPath(); ctx.arc(30, 9, 9, Math.PI * 0.35, Math.PI * 1.95); ctx.stroke();
    ctx.strokeStyle = "#94a3b8"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(30, 9, 9, Math.PI * 0.35, Math.PI * 1.95); ctx.stroke();
    ctx.restore();
  };
  const hostX = 0.18 * W, guestX = 0.82 * W;
  const hostY = st.hostY * H, guestY = st.guestY * H;
  const tugVictim = st.phase === "tug" ? (st.tugBy === "host" ? "guest" : "host") : "";
  // Aim: big dashed arrow + reticle + power (Arena design).
  if (aim && st.phase === "aim") {
    const fromX = mySide === "host" ? hostX : guestX;
    const fromY = mySide === "host" ? hostY : guestY;
    const range = (0.35 + aim.power * 0.55) * W;
    const tx = fromX + Math.cos(aim.angle) * range;
    const ty = Math.min(H - 10 * s, Math.max(10 * s, fromY + Math.sin(aim.angle) * range * 1.6 * (H / W)));
    for (const [col, lw] of [["rgba(255,255,255,0.9)", 9 * s], ["#ffd83d", 5.5 * s]] as const) {
      ctx.strokeStyle = col; ctx.lineWidth = lw; ctx.setLineDash([16 * s, 12 * s]); ctx.lineCap = "round";
      ctx.beginPath(); ctx.moveTo(fromX, fromY); ctx.lineTo(tx, ty); ctx.stroke();
    }
    ctx.setLineDash([]);
    // Arrowhead.
    const ah = Math.atan2(ty - fromY, tx - fromX);
    ctx.fillStyle = "#ffd83d";
    ctx.beginPath();
    ctx.moveTo(tx + Math.cos(ah) * 18 * s, ty + Math.sin(ah) * 18 * s);
    ctx.lineTo(tx + Math.cos(ah + 2.5) * 15 * s, ty + Math.sin(ah + 2.5) * 15 * s);
    ctx.lineTo(tx + Math.cos(ah - 2.5) * 15 * s, ty + Math.sin(ah - 2.5) * 15 * s);
    ctx.closePath(); ctx.fill();
    // Reticle.
    ctx.strokeStyle = "#ff3b30"; ctx.lineWidth = 3.5 * s;
    ctx.beginPath(); ctx.arc(tx, ty, 17 * s, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(tx, ty, 4 * s, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(tx - 24 * s, ty); ctx.lineTo(tx - 10 * s, ty);
    ctx.moveTo(tx + 10 * s, ty); ctx.lineTo(tx + 24 * s, ty);
    ctx.moveTo(tx, ty - 24 * s); ctx.lineTo(tx, ty - 10 * s);
    ctx.moveTo(tx, ty + 10 * s); ctx.lineTo(tx, ty + 24 * s);
    ctx.stroke();
    // Power label.
    ctx.font = `bold ${Math.max(15, H * 0.05)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.lineWidth = 4 * s; ctx.strokeStyle = "rgba(10,25,50,0.75)";
    const label = `${Math.round(aim.power * 100)}%`;
    ctx.strokeText(label, tx, ty - 30 * s);
    ctx.fillStyle = "#ffd83d"; ctx.fillText(label, tx, ty - 30 * s);
  }
  // Flying / latched hook + rope.
  if ((st.phase === "hook_flying" || st.phase === "tug") && st.hookBy) {
    const fromX = (st.hookBy === "host" ? 0.18 : 0.82) * W;
    const fromY = (st.hookBy === "host" ? st.hostY : st.guestY) * H;
    let hx = st.hookTx * W, hy = st.hookTy * H;
    if (st.phase === "hook_flying") {
      const t = Math.min(1, Math.max(0, (nowMs - st.hookAt) / Math.max(1, st.resolveAt - st.hookAt)));
      hx = (st.hookX + (st.hookTx - st.hookX) * t) * W;
      hy = (st.hookY + (st.hookTy - st.hookY) * t) * H - Math.sin(t * Math.PI) * 30 * s;
    } else {
      hx = st.tugBy === "host" ? guestX : hostX;
      hy = st.tugBy === "host" ? guestY : hostY;
    }
    ctx.strokeStyle = st.phase === "tug" ? "#ff9500" : "#ffffff";
    ctx.lineWidth = 3.5 * s; ctx.lineCap = "round";
    ctx.beginPath(); ctx.moveTo(fromX, fromY);
    ctx.quadraticCurveTo((fromX + hx) / 2, (fromY + hy) / 2 + (st.phase === "tug" ? Math.sin(nowMs / 40) * 4 * s : 16 * s), hx, hy);
    ctx.stroke();
    ctx.strokeStyle = "#cbd5e1"; ctx.lineWidth = 5 * s;
    ctx.beginPath(); ctx.arc(hx, hy, 10 * s, Math.PI * 0.3, Math.PI * 1.95); ctx.stroke();
  }
  // BLUE left, ORANGE right — always (Arena design).
  charAt(hostX, hostY, "#2f7fe0", "#1d4f96", "#ff3b30", false, tugVictim === "host");
  charAt(guestX, guestY, "#f5821f", "#b45309", "#2563eb", true, tugVictim === "guest");
  // Scoreboard pill + name plates.
  const plate = (x: number, text: string, col: string) => {
    ctx.font = `bold ${Math.max(13, H * 0.042)}px sans-serif`;
    const wdt = ctx.measureText(text).width + 26 * s;
    const cx = Math.min(W - wdt / 2 - 4 * s, Math.max(wdt / 2 + 4 * s, x));
    ctx.fillStyle = "rgba(8,25,52,0.72)";
    ctx.beginPath(); ctx.roundRect(cx - wdt / 2, 12 * s, wdt, 32 * s, 16 * s); ctx.fill();
    ctx.strokeStyle = col; ctx.lineWidth = 2 * s; ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.textAlign = "center";
    ctx.fillText(text, cx, 35 * s);
  };
  plate(Math.max(hostX, W * 0.30), `🔵 ${hostName}`, "#4da3ff"); // clear of pause/mute/⛶ row
  plate(guestX, `${guestName} 🟠`, "#ff9500");
  ctx.font = `bold ${Math.max(15, H * 0.052)}px sans-serif`;
  const mid = `${hostScore}  —  ${guestScore}`;
  const mw2 = ctx.measureText(mid).width + 90 * s;
  ctx.fillStyle = "rgba(8,25,52,0.78)";
  ctx.beginPath(); ctx.roundRect(W / 2 - mw2 / 2, 10 * s, mw2, 40 * s, 20 * s); ctx.fill();
  ctx.strokeStyle = "#ffd83d"; ctx.lineWidth = 2 * s; ctx.stroke();
  ctx.fillStyle = "#fff"; ctx.textAlign = "center";
  ctx.fillText(mid, W / 2, 39 * s);
  // Score pips (first to 3).
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = i < hostScore ? "#4da3ff" : "rgba(255,255,255,0.35)";
    ctx.beginPath(); ctx.arc(W / 2 - 34 * s + i * 16 * s, 62 * s, 5.5 * s, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = i < guestScore ? "#ff9500" : "rgba(255,255,255,0.35)";
    ctx.beginPath(); ctx.arc(W / 2 + 34 * s - i * 16 * s, 62 * s, 5.5 * s, 0, Math.PI * 2); ctx.fill();
  }
  ctx.font = `bold ${Math.max(12, H * 0.038)}px sans-serif`;
  ctx.fillStyle = "#0b3b5e";
  ctx.fillText(`အချီ ${st.round} • ၃ မှတ် အရင် နိုင်မယ်`, W / 2, 86 * s);
  if (st.msg) {
    ctx.font = `bold ${Math.max(16, H * 0.058)}px sans-serif`;
    const wdt = Math.min(W - 16 * s, ctx.measureText(st.msg).width + 40 * s);
    ctx.fillStyle = "rgba(8,25,52,0.8)";
    ctx.beginPath(); ctx.roundRect(W / 2 - wdt / 2, H * 0.15, wdt, 44 * s, 22 * s); ctx.fill();
    ctx.strokeStyle = "#ffd83d"; ctx.lineWidth = 2 * s; ctx.stroke();
    ctx.fillStyle = "#ffd83d"; ctx.textAlign = "center";
    ctx.fillText(st.msg, W / 2, H * 0.15 + 30 * s);
  }
  // Tug meter.
  if (st.phase === "tug") {
    const mw = W * 0.44, mx = (W - mw) / 2, my = H * 0.84;
    ctx.fillStyle = "rgba(8,25,52,0.8)";
    ctx.beginPath(); ctx.roundRect(mx - 6 * s, my - 34 * s, mw + 12 * s, 62 * s, 14 * s); ctx.fill();
    ctx.fillStyle = "#334155";
    ctx.beginPath(); ctx.roundRect(mx, my, mw, 18 * s, 9 * s); ctx.fill();
    const frac = Math.min(1, Math.max(0, 0.5 + st.tugMeter / 24));
    ctx.fillStyle = st.tugBy === mySide ? "#22c55e" : "#ef4444";
    if (frac > 0.02) {
      ctx.beginPath(); ctx.roundRect(mx, my, mw * frac, 18 * s, 9 * s); ctx.fill();
    }
    ctx.fillStyle = "#fff"; ctx.font = `bold ${Math.max(13, H * 0.045)}px sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(st.tugBy === mySide ? "🪝 ဆွဲပါ! အမြန် နှိပ်ပါ" : "💨 လွတ်အောင် အမြန် နှိပ်ပါ", W / 2, my - 12 * s);
  }
}

function HookArena({
  lang, st, mySide, hostScore, guestScore, hostName, guestName,
  onMove, onThrow, onTap, onExit, onRestart,
}: {
  lang: Lang; st: HookSt; mySide: "host" | "guest";
  hostScore: number; guestScore: number; hostName: string; guestName: string;
  onMove: (y: number) => void;
  onThrow: (angle: number, power: number) => void;
  onTap: () => void;
  onExit?: () => void;
  onRestart?: () => void;
}) {
  const cvRef = useRef<HTMLCanvasElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [isFs, setIsFs] = useState(() => hookIsFullscreen());
  // One-time first-tap fullscreen retry (guest whose arena mounted with
  // no user gesture). Consumed by the first pointerdown that actually
  // attempts entry, or by the fullscreen toggle — never re-armed, so
  // intentionally leaving fullscreen is not fought by the next tap.
  const fsRetryUsedRef = useRef(false);
  const stRef = useRef(st); stRef.current = st;
  const aimRef = useRef<{ angle: number; power: number } | null>(null);
  const [aimUi, setAimUi] = useState<{ angle: number; power: number } | null>(null);
  const [moveKnob, setMoveKnob] = useState({ x: 0, y: 0 });
  const [aimKnob, setAimKnob] = useState({ x: 0, y: 0 });
  const [paused, setPaused] = useState(false);
  const [muted, setMuted] = useState(() => {
    try { return localStorage.getItem("hook-muted") === "1"; } catch { return false; }
  });
  const [, setTick] = useState(0);
  const myYRef = useRef(mySide === "host" ? st.hostY : st.guestY);
  const lastRoundRef = useRef(st.round);
  if (st.round !== lastRoundRef.current) {
    lastRoundRef.current = st.round;
    myYRef.current = mySide === "host" ? st.hostY : st.guestY;
  }
  useEffect(() => {
    let raf = 0;
    const loop = () => {
      const cv = cvRef.current;
      if (cv) {
        const s = { ...stRef.current };
        if (mySide === "host") s.hostY = myYRef.current; else s.guestY = myYRef.current;
        hookDrawArena(cv, s, mySide, aimRef.current, Date.now(), hostScore, guestScore, hostName, guestName);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mySide, hostScore, guestScore, hostName, guestName]);
  // Cooldown sweep/countdown ticker.
  useEffect(() => {
    const iv = window.setInterval(() => setTick((t) => t + 1), 100);
    return () => clearInterval(iv);
  }, []);
  // Batch 56: enter true fullscreen + landscape lock on arena mount
  // (the entry tap's transient activation usually still covers this;
  // the first-tap handler below retries when it does not, e.g. the
  // guest whose match went live without them tapping). Unmount always
  // unlocks + exits so the rest of FFL is never stuck landscape.
  useEffect(() => {
    // Batch 57: truly fullscreen in-app, not just browser fullscreen.
    // The arena portals to <body> (below) because it used to mount
    // inside the shell's .view-enter wrapper — that wrapper's retained
    // animation transform made it the containing block for the arena's
    // position:fixed, so the arena filled only the content column and
    // the app header + bottom nav stayed visible around it even in
    // browser fullscreen (owner screenshot 2026-12-24). The body class
    // additionally hides the shell <main> (header included) and the
    // bottom nav and locks scroll for as long as the arena is mounted;
    // cleanup restores everything on every exit path (match end,
    // leave, pause-menu exit, tab switch, unmount).
    document.body.classList.add("hook-arena-open");
    void hookEnterFullscreen();
    const onFsChange = () => setIsFs(hookIsFullscreen());
    document.addEventListener("fullscreenchange", onFsChange);
    document.addEventListener("webkitfullscreenchange", onFsChange);
    return () => {
      document.removeEventListener("fullscreenchange", onFsChange);
      document.removeEventListener("webkitfullscreenchange", onFsChange);
      document.body.classList.remove("hook-arena-open");
      hookExitFullscreen();
    };
  }, []);
  // Batch 56: canvas backing store = real container size x DPR (cap 2),
  // re-fitted on every viewport change — no fixed 1280x720 stretch at
  // any aspect. Layout effect so the first paint is already correct.
  useLayoutEffect(() => {
    const fit = () => {
      const root = rootRef.current, cv = cvRef.current;
      if (!root || !cv) return;
      const w = root.clientWidth || window.innerWidth;
      const h = root.clientHeight || window.innerHeight;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const tw = Math.max(1, Math.round(w * dpr));
      const th = Math.max(1, Math.round(h * dpr));
      if (cv.width !== tw) cv.width = tw;
      if (cv.height !== th) cv.height = th;
    };
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("orientationchange", fit);
    document.addEventListener("fullscreenchange", fit);
    document.addEventListener("webkitfullscreenchange", fit);
    const vv = window.visualViewport;
    if (vv) vv.addEventListener("resize", fit);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined" && rootRef.current) {
      ro = new ResizeObserver(fit);
      ro.observe(rootRef.current);
    }
    // No scroll / bounce / pinch-zoom inside the arena.
    const root = rootRef.current;
    const prevent = (e: Event) => { e.preventDefault(); };
    if (root) {
      root.addEventListener("touchmove", prevent, { passive: false });
      root.addEventListener("gesturestart", prevent);
    }
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("orientationchange", fit);
      document.removeEventListener("fullscreenchange", fit);
      document.removeEventListener("webkitfullscreenchange", fit);
      if (vv) vv.removeEventListener("resize", fit);
      if (ro) ro.disconnect();
      if (root) {
        root.removeEventListener("touchmove", prevent);
        root.removeEventListener("gesturestart", prevent);
      }
    };
  }, []);
  // Every arena exit path leaves fullscreen/landscape first.
  const handleExit = () => {
    hookExitFullscreen();
    if (onExit) onExit();
  };
  const toggleFullscreen = () => {
    fsRetryUsedRef.current = true;
    if (hookIsFullscreen()) {
      try {
        const d = document as HookFsDocument;
        if (d.fullscreenElement) void document.exitFullscreen().catch(() => {});
        else if (d.webkitFullscreenElement
          && typeof d.webkitExitFullscreen === "function")
          void d.webkitExitFullscreen();
      } catch { /* ignore */ }
    } else {
      void hookEnterFullscreen();
    }
  };
  const beep = (freq: number, ms: number) => {
    if (muted) return;
    try {
      const AC = window.AudioContext
        || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;
      const ac = new AC();
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.frequency.value = freq; osc.type = "sine";
      gain.gain.setValueAtTime(0.08, ac.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + ms / 1000);
      osc.connect(gain); gain.connect(ac.destination);
      osc.start(); osc.stop(ac.currentTime + ms / 1000);
      osc.onended = () => { void ac.close().catch(() => {}); };
    } catch { /* audio unavailable — game continues silently */ }
  };
  const toggleMute = () => {
    setMuted((m) => {
      try { localStorage.setItem("hook-muted", m ? "0" : "1"); } catch { /* ignore */ }
      return !m;
    });
  };
  // Independent multitouch: each stick tracks ONLY its own pointer id,
  // so move + aim work simultaneously with two thumbs.
  const moveDrag = useRef<{ id: number; startClientY: number; startY: number } | null>(null);
  const aimDrag = useRef<{ id: number; x: number; y: number } | null>(null);
  const cdUntil = mySide === "host" ? st.cdHost : st.cdGuest;
  const cdLeft = Math.max(0, cdUntil - Date.now());
  const cooling = st.phase === "aim" && cdLeft > 0;
  const cdFrac = cooling ? Math.min(1, cdLeft / 2000) : 0;
  const clampKnob = (dx: number, dy: number) => {
    const len = Math.hypot(dx, dy);
    const max = 36;
    if (len <= max) return { x: dx, y: dy };
    return { x: (dx / len) * max, y: (dy / len) * max };
  };
  const stickBase = "absolute flex items-center justify-center rounded-full text-center font-extrabold backdrop-blur-[2px]";
  // Safe-area aware: notch / camera cutout / gesture bar never covers a
  // stick, while the arena background still paints edge-to-edge.
  const stickSize = {
    width: "min(34vw, 42vh, 148px)", height: "min(34vw, 42vh, 148px)",
    touchAction: "none" as const,
    bottom: "calc(1rem + env(safe-area-inset-bottom))",
  };
  // Batch 57: portal to <body> so no transformed/clipped ancestor in
  // the app shell can shrink the fixed arena — it covers the whole
  // viewport edge-to-edge, above header and bottom nav (z-200).
  return createPortal(
    <div ref={rootRef}
      className="hook-arena-root fixed inset-0 z-[200] select-none overflow-hidden"
      style={{ touchAction: "none" }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={() => {
        // First tap inside the arena retries fullscreen + landscape
        // lock if mount entry was refused for lack of a user gesture.
        if (fsRetryUsedRef.current || hookIsFullscreen()) return;
        fsRetryUsedRef.current = true;
        void hookEnterFullscreen();
      }}>
      <canvas ref={cvRef} className="absolute inset-0 block h-full w-full" />
      {/* Pause / mute / fullscreen — safe-area offset, arena paints under the cutout */}
      <div className="absolute flex gap-2"
        style={{
          top: "calc(0.75rem + env(safe-area-inset-top))",
          left: "calc(0.75rem + env(safe-area-inset-left))",
        }}>
        <button type="button" aria-label={L(lang, "ခဏရပ်ရန်", "Pause")} onClick={() => setPaused(true)}
          className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-white/60 bg-[#081932]/70 text-lg text-white">
          ⏸️
        </button>
        <button type="button" aria-label={muted ? L(lang, "အသံဖွင့်ရန်", "Unmute") : L(lang, "အသံပိတ်ရန်", "Mute")} onClick={toggleMute}
          className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-white/60 bg-[#081932]/70 text-lg text-white">
          {muted ? "🔇" : "🔊"}
        </button>
        <button type="button"
          aria-label={isFs ? L(lang, "အပြည့်မျက်နှာပြင် ထွက်ရန်", "Exit fullscreen") : L(lang, "အပြည့်မျက်နှာပြင် ဝင်ရန်", "Enter fullscreen")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={toggleFullscreen}
          className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-white/60 bg-[#081932]/70 text-lg text-white">
          ⛶
        </button>
      </div>
      {/* 🔴 RED move stick — bottom-left, never swapped */}
      <div
        role="button"
        aria-label={L(lang, "ရွှေ့ရန်", "Move")}
        className={`${stickBase} border-4 border-red-400/90 bg-red-500/25 text-red-50`}
        style={{ ...stickSize, left: "calc(1rem + env(safe-area-inset-left))" }}
        onPointerDown={(e) => {
          if (paused || moveDrag.current) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          moveDrag.current = { id: e.pointerId, startClientY: e.clientY, startY: myYRef.current };
        }}
        onPointerMove={(e) => {
          const d = moveDrag.current;
          if (!d || d.id !== e.pointerId) return;
          setMoveKnob(clampKnob(0, e.clientY - d.startClientY));
          const y = Math.min(0.88, Math.max(0.12, d.startY + (e.clientY - d.startClientY) / 170));
          myYRef.current = y;
          onMove(y);
        }}
        onPointerUp={(e) => {
          if (moveDrag.current?.id !== e.pointerId) return;
          moveDrag.current = null; setMoveKnob({ x: 0, y: 0 });
        }}
        onPointerCancel={(e) => {
          if (moveDrag.current?.id !== e.pointerId) return;
          moveDrag.current = null; setMoveKnob({ x: 0, y: 0 });
        }}
      >
        <div className="pointer-events-none absolute inset-0 rounded-full border border-white/25" />
        <div className="pointer-events-none flex h-[46%] w-[46%] flex-col items-center justify-center rounded-full border-2 border-red-200/80 bg-red-500/55 text-[11px] leading-tight shadow-lg"
          style={{ transform: `translate(${moveKnob.x}px, ${moveKnob.y}px)` }}>
          <span className="text-base">🕹️</span>
          {L(lang, "ရွှေ့ရန်", "MOVE")}
        </div>
      </div>
      {/* 🟡 YELLOW aim/hook stick — bottom-right, never swapped */}
      <div
        role="button"
        aria-label={L(lang, "ချိတ်ပစ်ရန်", "Aim and throw hook")}
        className={`${stickBase} border-4 border-yellow-300/95 bg-yellow-400/25 text-yellow-50`}
        style={{ ...stickSize, right: "calc(1rem + env(safe-area-inset-right))" }}
        onPointerDown={(e) => {
          if (paused || aimDrag.current) return;
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          if (stRef.current.phase === "tug") { beep(660, 70); onTap(); return; }
          aimDrag.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
        }}
        onPointerMove={(e) => {
          const d = aimDrag.current;
          if (!d || d.id !== e.pointerId) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          setAimKnob(clampKnob(dx, dy));
          const len = Math.hypot(dx, dy);
          // Dead-zone: back inside it cancels the aim.
          if (len < 18) { aimRef.current = null; setAimUi(null); return; }
          const aim = { angle: Math.atan2(dy, dx), power: Math.min(1, (len - 18) / 112) };
          aimRef.current = aim; setAimUi(aim);
        }}
        onPointerUp={(e) => {
          if (aimDrag.current?.id !== e.pointerId) return;
          const aim = aimRef.current;
          aimDrag.current = null; aimRef.current = null; setAimUi(null); setAimKnob({ x: 0, y: 0 });
          // Release throws; dead-zone (aim null) cancels.
          if (aim && stRef.current.phase === "aim" && !cooling) {
            beep(880, 110);
            onThrow(aim.angle, aim.power);
          }
        }}
        onPointerCancel={(e) => {
          if (aimDrag.current?.id !== e.pointerId) return;
          aimDrag.current = null; aimRef.current = null; setAimUi(null); setAimKnob({ x: 0, y: 0 });
        }}
      >
        <div className="pointer-events-none absolute inset-0 rounded-full border border-white/25" />
        {cooling && (
          <div className="pointer-events-none absolute inset-0 rounded-full"
            style={{ background: `conic-gradient(rgba(8,25,52,0.72) ${cdFrac * 360}deg, transparent ${cdFrac * 360}deg)` }} />
        )}
        <div className="pointer-events-none relative flex h-[46%] w-[46%] flex-col items-center justify-center rounded-full border-2 border-yellow-100/90 bg-yellow-400/60 text-[11px] leading-tight text-yellow-950 shadow-lg"
          style={{ transform: `translate(${aimKnob.x}px, ${aimKnob.y}px)` }}>
          <span className="text-base">🪝</span>
          {st.phase === "tug"
            ? L(lang, "နှိပ်ပါ!", "TAP!")
            : cooling ? `${(cdLeft / 1000).toFixed(1)}s` : L(lang, "ချိတ်ပစ်ရန်", "HOOK")}
          {aimUi && <span className="font-extrabold">{Math.round(aimUi.power * 100)}%</span>}
        </div>
      </div>
      {st.phase === "tug" && !paused && (
        <button type="button" aria-label={L(lang, "ဆွဲရန် နှိပ်ပါ", "Tap to pull")}
          onClick={() => { beep(660, 70); onTap(); }}
          className="absolute bottom-[24%] left-1/2 -translate-x-1/2 rounded-full border-2 border-[#ffe9a8] bg-gradient-to-b from-[#f59e0b] to-[#b45309] px-9 py-3.5 text-lg font-extrabold text-white shadow-xl active:scale-95">
          {st.tugBy === mySide ? "🪝 ဆွဲပါ!" : "💨 လွတ်အောင် နှိပ်ပါ!"}
        </button>
      )}
      {/* Portrait: rotate to landscape */}
      <div className="absolute inset-0 z-20 hidden flex-col items-center justify-center gap-3 bg-[#081932]/92 p-6 text-center portrait:flex">
        <p className="text-6xl">📱↻</p>
        <p className="text-xl font-extrabold text-white">{L(lang, "ဖုန်းကို ဘေးတိုက် လှည့်ပါ", "Rotate your phone")}</p>
        <p className="max-w-xs text-sm text-sky-200">
          {L(lang, "Hook Duel ကို landscape (ဘေးတိုက်) ဆော့ရပါတယ် — 🔴 ဘယ်ဘက် ရွှေ့ရန်၊ 🟡 ညာဘက် ချိတ်ပစ်ရန်",
            "Hook Duel is played in landscape — 🔴 left to move, 🟡 right to aim and throw")}
        </p>
        {onExit && (
          <button type="button" onClick={handleExit}
            onPointerDown={(e) => e.stopPropagation()}
            className="mt-2 rounded-full border-2 border-white/50 px-6 py-2.5 font-extrabold text-white">
            ‹ {L(lang, "နောက်သို့", "Back")}
          </button>
        )}
      </div>
      {/* Pause overlay (input lock; a live stake game keeps running server-side) */}
      {paused && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#081932]/88 p-6 text-center">
          <p className="text-5xl">⏸️</p>
          <p className="text-xl font-extrabold text-white">{L(lang, "ခဏ ရပ်ထားပါတယ်", "Paused")}</p>
          <p className="max-w-xs text-sm text-sky-200">
            🔵 {hostName} {hostScore} — {guestScore} {guestName} 🟠
          </p>
          <button type="button" onClick={() => { void hookEnterFullscreen(); setPaused(false); }}
            className="w-64 rounded-full bg-gradient-to-b from-[#f59e0b] to-[#b45309] px-6 py-3 text-base font-extrabold text-white shadow-lg active:scale-95">
            ▶️ {L(lang, "ဆက်ဆော့မယ်", "Resume")}
          </button>
          <button type="button" onClick={toggleMute}
            className="w-64 rounded-full border-2 border-white/50 px-6 py-2.5 font-extrabold text-white">
            {muted ? "🔇 " : "🔊 "}{muted ? L(lang, "အသံဖွင့်မယ်", "Unmute") : L(lang, "အသံပိတ်မယ်", "Mute")}
          </button>
          {onExit && (
            <button type="button" onClick={handleExit}
              onPointerDown={(e) => e.stopPropagation()}
              className="w-64 rounded-full border-2 border-white/50 px-6 py-2.5 font-extrabold text-white">
              ‹ {L(lang, "ထွက်မယ်", "Exit")}
            </button>
          )}
        </div>
      )}
      {/* Finished (practice): rematch / exit without leaving the arena */}
      {st.phase === "finished" && !paused && (
        <div className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-3 bg-[#081932]/70 p-6 text-center">
          <p className="text-2xl font-extrabold text-white">{st.msg}</p>
          <p className="text-sky-200">🔵 {hostScore} — {guestScore} 🟠</p>
          {onRestart && (
            <button type="button" onClick={() => { void hookEnterFullscreen(); onRestart(); }}
              className="w-64 rounded-full bg-gradient-to-b from-[#f59e0b] to-[#b45309] px-6 py-3 text-base font-extrabold text-white shadow-lg active:scale-95">
              🔁 {L(lang, "နောက်တစ်ပွဲ", "Play again")}
            </button>
          )}
          {onExit && (
            <button type="button" onClick={handleExit}
              onPointerDown={(e) => e.stopPropagation()}
              className="w-64 rounded-full border-2 border-white/50 px-6 py-2.5 font-extrabold text-white">
              ‹ {L(lang, "နောက်သို့", "Back")}
            </button>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}

/** Free practice vs AI — client-only simulation, no coins. */
function HookPractice({ lang, me, back }: { lang: Lang; me: Player; back: () => void }) {
  const [diff, setDiff] = useState<"easy" | "normal" | "hard">("normal");
  const [started, setStarted] = useState(false);
  const [score, setScore] = useState({ me: 0, ai: 0 });
  const [st, setSt] = useState<HookSt>(() => hookParse("{}"));
  const stRef = useRef(st); stRef.current = st;
  const scoreRef = useRef(score); scoreRef.current = score;
  const timers = useRef<number[]>([]);
  // Batch 56: one latch per throw — rope-touch (move/interval) and the
  // resolve timer can both fire for the same flight; only the first
  // starts the tug.
  const tugForRef = useRef(0);
  const later = (fn: () => void, ms: number) => {
    const t = window.setTimeout(fn, ms); timers.current.push(t);
  };
  useEffect(() => () => { timers.current.forEach((t) => clearTimeout(t)); }, []);
  const aiParams = diff === "easy" ? { err: 0.16, delay: 2600, tug: 0.45 }
    : diff === "hard" ? { err: 0.045, delay: 1300, tug: 0.95 }
    : { err: 0.09, delay: 1900, tug: 0.7 };
  const resetRound = (msg: string) => {
    setSt((s) => ({ ...s, phase: "round_end", msg, hookBy: "", tugBy: "", tugMeter: 0 }));
    later(() => {
      if (scoreRef.current.me >= 3 || scoreRef.current.ai >= 3) {
        setSt((s) => ({ ...s, phase: "finished", msg: scoreRef.current.me >= 3 ? "🏆 နိုင်ပါတယ်!" : "AI နိုင်သွားပါတယ်" }));
        return;
      }
      setSt((s) => ({ ...hookParse("{}"), round: s.round + 1, hostY: s.hostY, guestY: 0.5 }));
      scheduleAi();
    }, 2000);
  };
  const startTug = (by: "host" | "guest") => {
    const s = stRef.current;
    if (s.phase !== "hook_flying") return; // already resolved — no double-latch
    if (s.hookAt !== 0 && tugForRef.current === s.hookAt) return;
    tugForRef.current = s.hookAt;
    {
      setSt((x) => ({ ...x, phase: "tug", tugBy: by, tugMeter: 0, msg: "ချိတ်မိပြီ! ဆွဲပါ / လွတ်အောင် နှိပ်ပါ" }));
      // AI tug pressure / escape pressure.
      const startedAt = Date.now();
      const iv = window.setInterval(() => {
        const cur = stRef.current;
        if (cur.phase !== "tug") { clearInterval(iv); return; }
        const aiIsThrower = cur.tugBy === "guest";
        const delta = (aiIsThrower ? 1 : -1) * (Math.random() < aiParams.tug ? 1 : 0);
        const meter = cur.tugMeter + delta;
        if (meter >= 12 || meter <= -12 || Date.now() - startedAt > 6000) {
          clearInterval(iv);
          const throwerWins = meter > 0;
          if (throwerWins) {
            if (cur.tugBy === "host") setScore((x) => ({ ...x, me: x.me + 1 }));
            else setScore((x) => ({ ...x, ai: x.ai + 1 }));
            later(() => resetRound("မြစ်ထဲ ဆွဲချလိုက်ပြီ! 💦"), 60);
          } else {
            setSt((x) => ({ ...x, phase: "aim", hookBy: "", tugBy: "", tugMeter: 0, msg: "လွတ်သွားပြီ!" }));
            scheduleAi();
          }
          return;
        }
        setSt((x) => ({ ...x, tugMeter: meter }));
      }, 160);
      timers.current.push(iv);
    }
  };
  const resolveThrow = (by: "host" | "guest", tx: number, ty: number) => {
    const s = stRef.current;
    if (s.phase !== "hook_flying") return; // rope latch already fired
    const vx = by === "host" ? 0.82 : 0.18;
    const vy = by === "host" ? s.guestY : s.hostY;
    // Batch 56 swept path: the whole flight segment origin -> target,
    // not just the landing point — flying THROUGH the character (or
    // grazing the hit circle) latches, same radius/metric as server.
    if (hookSegmentTouches(s.hookX, s.hookY, tx, ty, vx, vy)) {
      startTug(by);
    } else {
      setSt((x) => ({ ...x, phase: "aim", hookBy: "", msg: "လွဲသွားပြီ",
        cdHost: by === "host" ? Date.now() + 2000 : x.cdHost,
        cdGuest: by === "guest" ? Date.now() + 2000 : x.cdGuest }));
      scheduleAi();
    }
  };
  const doThrow = (by: "host" | "guest", angle: number, power: number) => {
    const s = stRef.current;
    if (s.phase !== "aim") return;
    const fromX = by === "host" ? 0.18 : 0.82;
    const fromY = by === "host" ? s.hostY : s.guestY;
    const range = 0.35 + power * 0.55;
    const tx = fromX + Math.cos(angle) * range;
    const ty = Math.min(0.95, Math.max(0.05, fromY + Math.sin(angle) * range * 1.6));
    const now = Date.now();
    setSt((x) => ({ ...x, phase: "hook_flying", hookBy: by, hookX: fromX, hookY: fromY,
      hookTx: tx, hookTy: ty, hookAt: now, resolveAt: now + 450 + range * 700, msg: "" }));
    later(() => resolveThrow(by, tx, ty), 450 + range * 700);
  };
  const scheduleAi = () => {
    later(() => {
      const s = stRef.current;
      if (s.phase !== "aim" || scoreRef.current.me >= 3 || scoreRef.current.ai >= 3) return;
      // AI strafes toward a dodge spot, then throws at the player.
      const targetY = Math.min(0.85, Math.max(0.15, s.guestY + (Math.random() - 0.5) * 0.5));
      setSt((x) => ({ ...x, guestY: targetY }));
      later(() => {
        const cur = stRef.current;
        if (cur.phase !== "aim") return;
        const dx = 0.18 - 0.82;
        const dy = (cur.hostY + (Math.random() - 0.5) * 2 * aiParams.err - cur.guestY) / 1.6;
        const angle = Math.atan2(dy, dx);
        const power = Math.min(1, Math.max(0.2, (Math.hypot(dx, dy) - 0.35) / 0.55));
        doThrow("guest", angle, power);
      }, 500);
    }, aiParams.delay);
  };
  // Batch 56: mid-flight rope latch, symmetric for both victims —
  // mirrors the server's hookResolve poll check. Catches the hook head
  // / rope reaching the victim before resolveAt, and the victim
  // running into the rope between moves.
  const ropeCheckRef = useRef<() => void>(() => {});
  ropeCheckRef.current = () => {
    const s = stRef.current;
    if (s.phase === "hook_flying" && hookRopeTouchesVictim(s, Date.now()))
      startTug(s.hookBy as "host" | "guest");
  };
  useEffect(() => {
    const iv = window.setInterval(() => ropeCheckRef.current(), 100);
    return () => clearInterval(iv);
  }, []);
  const handlePracticeMove = (y: number) => {
    setSt((s) => ({ ...s, hostY: y }));
    // Player is the victim of the AI's flying hook: moving into the
    // rope latches immediately, before resolveAt (server hookMove
    // mirror). The thrower touching their own rope never latches.
    const s = stRef.current;
    if (s.phase === "hook_flying" && s.hookBy === "guest"
      && hookRopeTouchesVictim({ ...s, hostY: y }, Date.now()))
      startTug("guest");
  };
  if (!started) {
    return (
      <div className={`${cardCls} text-center`}>
        <p className="text-4xl">🤖🪝</p>
        <p className="mt-2 font-extrabold">{L(lang, "အခမဲ့ လေ့ကျင့်ပွဲ — Computer နဲ့ ဆော့ရန်", "Free practice vs Computer")}</p>
        <p className="mt-1 text-sm text-[var(--dim)]">Coin မပါပါ။ ကြေးပွဲက player အချင်းချင်းပဲ ဆော့ရပါတယ်။</p>
        <div className="mt-3 flex justify-center gap-2">
          {(["easy", "normal", "hard"] as const).map((d) => (
            <button key={d} type="button" onClick={() => setDiff(d)}
              className={diff === d ? btnPrimary : btnGhost}>
              {d === "easy" ? "အလွယ်" : d === "normal" ? "ပုံမှန်" : "ခက်ခဲ"}
            </button>
          ))}
        </div>
        <button type="button" className={`${btnPrimary} mt-4 w-full py-3 text-base`}
          onClick={() => { void hookEnterFullscreen(); setStarted(true); setScore({ me: 0, ai: 0 }); setSt(hookParse("{}")); later(scheduleAi, 600); }}>
          ▶️ စတင်မယ်
        </button>
        <button type="button" className={`${btnGhost} mt-2 w-full`} onClick={back}>‹ နောက်သို့</button>
      </div>
    );
  }
  return (
    <div>
      <HookArena lang={lang} st={st} mySide="host"
        hostScore={score.me} guestScore={score.ai}
        hostName={me.name} guestName="🤖 Computer"
        onMove={handlePracticeMove}
        onThrow={(angle, power) => doThrow("host", angle, power)}
        onTap={() => {
          const s = stRef.current;
          if (s.phase !== "tug") return;
          setSt((x) => ({ ...x, tugMeter: x.tugMeter + (x.tugBy === "host" ? 1 : -1) }));
        }}
        onExit={back}
        onRestart={() => { setScore({ me: 0, ai: 0 }); setSt(hookParse("{}")); later(scheduleAi, 600); }} />
      <p className="mt-2 text-center text-sm text-[var(--dim)]">
        🔴 ဘယ်ဘက် = ရွှေ့ရန် • 🟡 ညာဘက် = ဆွဲချိန်ပြီး လွှတ်ပစ်ရန် • ဖုန်းကို ဘေးတိုက် လှည့်ဆော့ပါ
      </p>
      {st.phase === "finished" && (
        <button type="button" className={`${btnPrimary} mt-3 w-full py-3`}
          onClick={() => { setScore({ me: 0, ai: 0 }); setSt(hookParse("{}")); later(scheduleAi, 600); }}>
          🔁 နောက်တစ်ပွဲ
        </button>
      )}
      <button type="button" className={`${btnGhost} mt-2 w-full`} onClick={back}>‹ နောက်သို့</button>
    </div>
  );
}

function HookView({ lang, me }: { lang: Lang; me: Player | null }) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<"menu" | "practice">("menu");
  const [stake, setStake] = useState(3000);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const list = useQuery({
    queryKey: ["hook-list", me?.id ?? 0],
    queryFn: () => api.hookList({ player_id: me!.id }),
    enabled: !!me && mode === "menu",
    refetchInterval: 3000,
  });
  const mine = list.data?.mine ?? null;
  const feePct = list.data?.fee_percent ?? 5;
  const feeFixed = list.data?.fee_fixed ?? -1;
  const feeLabel = feeFixed >= 0 ? `fee ${feeFixed.toLocaleString()} coins` : `fee ${feePct}%`;
  const winOf = (v: number) => feeFixed >= 0
    ? v * 2 - Math.min(feeFixed, v * 2)
    : Math.round(v * 2 * (1 - feePct / 100));
  const [liveGame, setLiveGame] = useState<HookGame | null>(null);
  const [arenaHidden, setArenaHidden] = useState(false);
  const activeId = liveGame?.id ?? mine?.id ?? 0;
  const poll = useQuery({
    queryKey: ["hook-game", activeId],
    queryFn: () => api.hookGet({ player_id: me!.id, game_id: activeId }),
    enabled: !!me && activeId > 0 && (mine?.status === "live" || liveGame?.status === "live" || liveGame?.status === "completed"),
    refetchInterval: 450,
  });
  const game = poll.data?.game ?? liveGame ?? mine;
  const act = async (fn: () => Promise<{ ok: boolean; error: string; game?: HookGame | null }>) => {
    setBusy(true); setErr("");
    try {
      const r = await fn();
      if (!r.ok) setErr(r.error || "မအောင်မြင်ပါ");
      if (r.game) setLiveGame(r.game);
      await qc.invalidateQueries({ queryKey: ["hook-list"] });
      await qc.invalidateQueries({ queryKey: ["bootstrap"] });
      return r;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "ချိတ်ဆက်မှု ပြဿနာ");
      return { ok: false, error: "err" };
    } finally { setBusy(false); }
  };
  if (!me) return <p className="py-8 text-center text-[var(--dim)]">Login ဝင်ပြီးမှ ဆော့လို့ရပါတယ်</p>;
  if (mode === "practice") return <HookPractice lang={lang} me={me} back={() => setMode("menu")} />;
  const mySide: "host" | "guest" = game && game.guest_id === me.id ? "guest" : "host";
  return (
    <div>
      <SectionTitle>🪝 {L(lang, "ချိတ်ပစ်ပွဲ (Hook Duel)", "Hook Duel")}</SectionTitle>
      {err && <p className="mb-2 rounded-xl border border-red-400/50 bg-red-500/15 p-2.5 text-sm text-red-200">{err}</p>}
      {game && game.status === "live" && arenaHidden ? (
        <div className={`${cardCls} text-center`}>
          <p className="font-extrabold">🪝 ပွဲ ဆက်လက် ကစားနေပါတယ် ({game.host_score} - {game.guest_score})</p>
          <p className="mt-1 text-sm text-[var(--dim)]">Coin ကြေး server မှာ ပိတ်ထားဆဲပါ — ပွဲထဲ ပြန်ဝင်ပြီး ဆက်ဆော့ပါ။</p>
          <button type="button" className={`${btnPrimary} mt-3 w-full py-3`}
            onClick={() => { void hookEnterFullscreen(); setArenaHidden(false); }}>
            ▶️ ပွဲထဲ ပြန်ဝင်မယ်
          </button>
          <button type="button" disabled={busy} className={`${btnGhost} mt-2 w-full`}
            onClick={() => void act(() => api.hookForfeit({ player_id: me.id, game_id: game.id }))}>
            ပြိုင်ဘက် 60 စက္ကန့် မရှိရင် အနိုင်တောင်းမယ်
          </button>
        </div>
      ) : game && game.status === "live" ? (
        <div>
          <HookArena lang={lang} st={hookParse(game.state_json)} mySide={mySide}
            hostScore={game.host_score} guestScore={game.guest_score}
            hostName={game.host_name} guestName={game.guest_name}
            onMove={(y) => { void api.hookMove({ player_id: me.id, game_id: game.id, y }).catch(() => {}); }}
            onThrow={(angle, power) => { void act(() => api.hookThrow({ player_id: me.id, game_id: game.id, angle, power })); }}
            onTap={() => { void api.hookTap({ player_id: me.id, game_id: game.id }).then((r) => { if (r.game) setLiveGame(r.game); }).catch(() => {}); }}
            onExit={() => setArenaHidden(true)} />
          <p className="mt-2 text-center text-sm text-[var(--dim)]">
            🪙 ကြေး {game.stake.toLocaleString()} • နိုင်သူ {winOf(game.stake).toLocaleString()} ရမယ် ({feeLabel}) • 🔴 ရွှေ့ • 🟡 ချိန်ပစ်
          </p>
          <button type="button" disabled={busy} className={`${btnGhost} mt-2 w-full`}
            onClick={() => void act(() => api.hookForfeit({ player_id: me.id, game_id: game.id }))}>
            ပြိုင်ဘက် 60 စက္ကန့် မရှိရင် အနိုင်တောင်းမယ်
          </button>
        </div>
      ) : game && game.status === "completed" ? (
        <div className={`${cardCls} text-center`}>
          <p className="text-5xl">{game.winner_id === me.id ? "🏆" : "💔"}</p>
          <p className="mt-2 text-lg font-extrabold">
            {game.winner_id === me.id ? "နိုင်ပါတယ်!" : "ရှုံးပါတယ်"} ({game.host_score} - {game.guest_score})
          </p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            {game.winner_id === me.id
              ? `Coin ${(game.stake * 2 - game.fee_amount).toLocaleString()} ရရှိပါတယ်`
              : `Stake ${game.stake.toLocaleString()} coins ဆုံးရှုံးပါတယ်`}
          </p>
          <button type="button" className={`${btnPrimary} mt-4 w-full py-3`}
            onClick={() => { setLiveGame(null); void list.refetch(); }}>
            Lobby စာရင်းသို့ ပြန်သွားမယ်
          </button>
        </div>
      ) : mine ? (
        <div className={cardCls}>
          <p className="font-extrabold">🪝 သင့် Lobby #{mine.id} • 🪙 {mine.stake.toLocaleString()}</p>
          <p className="mt-1 text-sm text-[var(--dim)]">
            Host: {mine.host_name}{mine.guest_id ? ` • ပြိုင်ဘက်: ${mine.guest_name}` : " • ပြိုင်ဘက် စောင့်နေပါတယ်…"}
          </p>
          {mine.host_id === me.id && mine.status === "full" && (
            <>
              <button type="button" disabled={busy} className={`${btnPrimary} mt-3 w-full py-3 text-base`}
                onClick={() => void act(() => api.hookStart({ player_id: me.id, game_id: mine.id }))}>
                ▶️ ပွဲစတင်မယ်
              </button>
              <button type="button" disabled={busy} className={`${btnGhost} mt-2 w-full`}
                onClick={() => void act(async () => { const r = await api.hookLeave({ player_id: me.id, game_id: mine.id, mode: "kick" }); return { ...r, game: null }; })}>
                ပြိုင်ဘက်ကို Kick လုပ်မယ် (coin ပြန်ပေးမယ်)
              </button>
            </>
          )}
          {mine.host_id === me.id && (
            <button type="button" disabled={busy} className={`${btnGhost} mt-2 w-full`}
              onClick={() => void act(async () => { const r = await api.hookLeave({ player_id: me.id, game_id: mine.id, mode: "cancel" }); return { ...r, game: null }; })}>
              Lobby ဖျက်မယ် (coin အကုန် ပြန်ရမယ်)
            </button>
          )}
          {mine.guest_id === me.id && (
            <p className="mt-2 text-sm text-amber-200">Host စတင်တာကို စောင့်ပါ…</p>
          )}
          {mine.guest_id === me.id && mine.status === "full" && (
            <button type="button" disabled={busy} className={`${btnGhost} mt-2 w-full`}
              onClick={() => void act(async () => { const r = await api.hookLeave({ player_id: me.id, game_id: mine.id, mode: "leave" }); return { ...r, game: null }; })}>
              ထွက်မယ် (coin ပြန်ရမယ်)
            </button>
          )}
        </div>
      ) : (
        <div>
          <div className={cardCls}>
            <p className="font-extrabold">💰 ကြေးပွဲ — Player အချင်းချင်း</p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Lobby ထောင်သူနဲ့ ဝင်သူ နှစ်ယောက်လုံး coin ပိတ်ထားမယ်။ ၃ မှတ် အရင်ရသူက pot − {feeLabel} ယူမယ်။
              တစ်အကောင့် တစ်နေရာပဲ ယူလို့ရပါတယ်။
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              {[1500, 3000, 5000, 10000, 20000].map((v) => (
                <button key={v} type="button" onClick={() => setStake(v)}
                  className={stake === v ? btnPrimary : btnGhost}>
                  🪙 {v.toLocaleString()}
                </button>
              ))}
              <input {...FIELDS.hookCreate.stake} aria-label="Hook Duel stake" value={stake}
                onChange={(e) => setStake(Math.max(0, Math.floor(Number(e.target.value) || 0)))}
                className="w-28 rounded-xl border border-[var(--border)] bg-[var(--surface-alt)] px-3 py-2 font-bold" />
            </div>
            {(list.data?.min_stake ?? 0) > 0 && (
              <p className="mt-2 text-xs text-[var(--dim)]">ကြေး အနည်းဆုံး {(list.data?.min_stake ?? 0).toLocaleString()} coins</p>
            )}
            <button type="button" disabled={busy || stake <= 0} className={`${btnPrimary} mt-3 w-full py-3 text-base`}
              onClick={() => void act(() => api.hookCreate({ player_id: me.id, stake }))}>
              ➕ Lobby ထောင်မယ် (🪙 {stake.toLocaleString()} ပိတ်ထားမယ်)
            </button>
            <button type="button" className={`${btnGhost} mt-2 w-full py-3`} onClick={() => setMode("practice")}>
              🤖 အခမဲ့ လေ့ကျင့်ပွဲ — Computer နဲ့ ဆော့မယ်
            </button>
          </div>
          <SectionTitle>📋 ဝင်လို့ရတဲ့ Lobby များ</SectionTitle>
          {list.isPending ? <p className="text-[var(--dim)]">Loading…</p>
            : (list.data?.lobbies ?? []).length === 0
              ? <p className="text-[var(--dim)]">Lobby မရှိသေးပါ — ကိုယ်တိုင် ထောင်လိုက်ပါ</p>
              : <div className="grid gap-2">
                  {(list.data?.lobbies ?? []).map((g) => (
                    <div key={g.id} className={`${cardCls} flex items-center gap-3`}>
                      <div className="min-w-0 flex-1">
                        <p className="truncate font-extrabold">🪝 {g.host_name}</p>
                        <p className="text-sm text-[var(--dim)]">ကြေး 🪙 {g.stake.toLocaleString()} • နိုင်ရင် {winOf(g.stake).toLocaleString()}</p>
                      </div>
                      <button type="button" disabled={busy} className={btnPrimary}
                        onClick={() => void act(() => api.hookJoin({ player_id: me.id, game_id: g.id }))}>
                        ဝင်မယ်
                      </button>
                    </div>
                  ))}
                </div>}
        </div>
      )}
    </div>
  );
}

/** Batch 55: the Challenge tab's two stake games side by side —
 *  MLBB challenges (1v1–5v5) and Hook Duel — selected with the
 *  two-button switch at the top. Only the selected game mounts, so
 *  the MLBB board polling never runs behind the Hook arena and vice
 *  versa. */
function ChallengeHub({ game, setGame, lang, me, settings, openMatch, openCount, lobbySignal, directSignal, openRules }: {
  game: ChallengeGame;
  setGame: (g: ChallengeGame) => void;
  lang: Lang;
  me: Player | null;
  settings: Settings;
  openMatch: (id: number) => void;
  openCount: number;
  lobbySignal?: { id: number; nonce: number } | null;
  directSignal?: { id: number; name: string; nonce: number } | null;
  openRules: () => void;
}) {
  const options: { id: ChallengeGame; title: string; sub: string }[] = [
    { id: "mlbb", title: `⚔️ ${L(lang, "MLBB စိန်ခေါ်ပွဲ", "MLBB Challenge")}`, sub: L(lang, "1v1 – 5v5 ကြေးပွဲ", "1v1 – 5v5 stake matches") },
    { id: "hook", title: `🪝 ${L(lang, "ချိတ်ပစ်ပွဲ", "Hook Duel")}`, sub: L(lang, "ကြေးပွဲ / AI လေ့ကျင့်", "Stake PvP / AI practice") },
  ];
  return (
    <div>
      <div className="mb-3 grid grid-cols-2 gap-2" role="group"
        aria-label={L(lang, "စိန်ခေါ်ပွဲ အမျိုးအစား ရွေးရန်", "Choose challenge game")}>
        {options.map((o) => {
          const selected = game === o.id;
          return (
            <button key={o.id} type="button" aria-pressed={selected} onClick={() => setGame(o.id)}
              className={`neon-btn min-w-0 rounded-2xl border-2 px-2 py-3 text-center ${selected
                ? "glow-cyan border-[#e9c767] bg-gradient-to-b from-[#2563eb] to-[#1e40af] text-white"
                : "border-[var(--border)] bg-[var(--surface)] text-[var(--text)]"}`}>
              <span className="block truncate text-[14px] font-extrabold">{o.title}</span>
              <span className={`mt-0.5 block truncate text-[11px] font-semibold ${selected ? "text-white/80" : "text-[var(--dim)]"}`}>{o.sub}</span>
            </button>
          );
        })}
      </div>
      {game === "hook" ? (
        <HookView lang={lang} me={me} />
      ) : (
        <ChallengeView lang={lang} me={me} settings={settings} openMatch={openMatch}
          openCount={openCount} lobbySignal={lobbySignal} directSignal={directSignal} openRules={openRules} />
      )}
    </div>
  );
}

type Tab = "home" | "challenge" | "tournament" | "diamond" | "chat" | "wallet" | "more";
type MoreSection = "menu" | "profile" | "team" | "leaderboard" | "referral" | "notifications" | "history" | "admin" | "gsetup" | "help" | "recovery" | "about" | "terms" | "privacy" | "contact";

/* ---------- Background Music (player side) ----------
 * The admin-managed playlist (settings.bgm_tracks) looping quietly in
 * the background. Hard rules:
 *  - BgmPlayer renders NOTHING (no hooks, no listeners, no audio
 *    element) when BGM is disabled in settings or the playlist is
 *    empty — zero overhead;
 *  - playback NEVER starts before BOTH the user's first pointerdown
 *    anywhere in the app AND the splash (.ffs-root) leaving the DOM —
 *    the browser autoplay rule. The tap that lifts the splash counts,
 *    so music may begin right after the splash node is removed;
 *  - every audio operation is wrapped in try/catch: BGM must never
 *    break or block the app.
 * Player prefs persist in localStorage: "ffl-bgm-on" ("1"/"0", default
 * on) and "ffl-bgm-volume" (0..1 float, default 0.35 when unset).
 * Refresh resume (E3): while playing, the current track + position are
 * saved to sessionStorage ("ffl-bgm-resume") every few seconds and on
 * pause / pagehide / hidden; on a RELOAD (same navigation detection as
 * the splash skip) the first playback start restores that track and
 * seeks to that position instead of restarting at 0:00. A fresh launch
 * is a new session, so it starts the playlist from the beginning. */
function BgmPlayer({ lang, settings }: { lang: Lang; settings: Settings }) {
  if (!settings.bgm_enabled || settings.bgm_tracks.length === 0) return null;
  // Remount the engine when the playlist itself changes so it restarts
  // cleanly on the new track list.
  const key = settings.bgm_tracks.map((t) => t.url).join("|");
  return <BgmEngine key={key} lang={lang} tracks={settings.bgm_tracks} />;
}

function BgmEngine({ lang, tracks }: { lang: Lang; tracks: { name: string; url: string }[] }) {
  const [on, setOn] = useState<boolean>(() => {
    try { return localStorage.getItem("ffl-bgm-on") !== "0"; } catch { return true; }
  });
  const [volume, setVolume] = useState<number>(() => {
    try {
      const raw = localStorage.getItem("ffl-bgm-volume");
      if (raw === null) return 0.35;
      const v = Number(raw);
      return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0.35;
    } catch { return 0.35; }
  });
  const [open, setOpen] = useState(false);
  // Draggable parking spot for the floating button: {x, y} = the
  // wrapper's fixed left/top in CSS px, persisted in localStorage
  // ("ffl-bgm-pos"). null = the shipped default (bottom-24 right-3).
  // Every read / restore / resize re-clamps so the 44px button stays
  // fully on screen and never under the bottom tab bar (a 92px floor
  // reserve: tab bar + safe area + gap — if a saved spot collides with
  // the tab bar it is nudged above it by the clamp itself).
  const BGM_BTN = 44;
  const BGM_FLOOR = 92;
  const clampBgmPos = (x: number, y: number): { x: number; y: number } => {
    const vw = typeof window !== "undefined" ? window.innerWidth : 390;
    const vh = typeof window !== "undefined" ? window.innerHeight : 844;
    return {
      x: Math.min(Math.max(4, x), Math.max(4, vw - BGM_BTN - 4)),
      y: Math.min(Math.max(4, y), Math.max(4, vh - BGM_BTN - BGM_FLOOR)),
    };
  };
  const [pos, setPos] = useState<{ x: number; y: number } | null>(() => {
    try {
      const raw = localStorage.getItem("ffl-bgm-pos");
      if (!raw) return null;
      const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
      if (typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
      return clampBgmPos(p.x, p.y);
    } catch { return null; }
  });
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number; active: boolean } | null>(null);
  const suppressClickRef = useRef(false);
  useEffect(() => {
    const onResize = () => setPos((p) => (p ? clampBgmPos(p.x, p.y) : p));
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onBtnPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    const cur = pos ?? clampBgmPos(window.innerWidth - 12 - BGM_BTN, window.innerHeight - 96 - BGM_BTN);
    dragRef.current = { startX: e.clientX, startY: e.clientY, origX: cur.x, origY: cur.y, active: false };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  const onBtnPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.active && Math.hypot(dx, dy) < 8) return; // tap threshold
    d.active = true;
    if (open) setOpen(false);
    setPos(clampBgmPos(d.origX + dx, d.origY + dy));
  };
  const onBtnPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.active) {
      // A drag just ended: persist the spot and swallow the click that
      // follows so the popover does NOT open on release.
      suppressClickRef.current = true;
      setPos((p) => {
        if (p) { try { localStorage.setItem("ffl-bgm-pos", JSON.stringify(p)); } catch { /* ignore */ } }
        return p;
      });
    }
  };
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const idxRef = useRef(0);
  const failRef = useRef(0);
  const startedRef = useRef(false);
  const tappedRef = useRef(false);
  const splashGoneRef = useRef(false);
  const wasPlayingRef = useRef(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const onRef = useRef(on);
  onRef.current = on;
  const volumeRef = useRef(volume);
  volumeRef.current = volume;

  // --- Refresh resume (E3) helpers ---
  const isReloadRef = useRef<boolean | null>(null);
  const isReloadNav = (): boolean => {
    if (isReloadRef.current !== null) return isReloadRef.current;
    let reload = false;
    try {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      if (nav) reload = nav.type === "reload";
      else {
        const legacy = (performance as unknown as { navigation?: { type?: number } }).navigation;
        if (legacy) reload = legacy.type === 1;
      }
    } catch { reload = false; }
    isReloadRef.current = reload;
    return reload;
  };
  const readResume = (): { idx: number; t: number; url: string } | null => {
    try {
      const raw = sessionStorage.getItem("ffl-bgm-resume");
      if (!raw) return null;
      const r = JSON.parse(raw) as { idx?: unknown; t?: unknown; url?: unknown };
      if (typeof r.t !== "number" || !Number.isFinite(r.t) || r.t < 0) return null;
      if (typeof r.url !== "string" || !r.url) return null;
      return { idx: typeof r.idx === "number" && Number.isFinite(r.idx) ? r.idx : -1, t: r.t, url: r.url };
    } catch { return null; }
  };
  const saveResume = () => {
    try {
      const a = audioRef.current;
      if (!a) return;
      const track = tracks[idxRef.current];
      if (!track) return;
      sessionStorage.setItem("ffl-bgm-resume", JSON.stringify({ idx: idxRef.current, t: a.currentTime || 0, url: track.url }));
    } catch { /* ignore */ }
  };
  const saveResumeRef = useRef(saveResume);
  saveResumeRef.current = saveResume;

  function ensureAudio(): HTMLAudioElement | null {
    if (audioRef.current) return audioRef.current;
    try {
      const a = new Audio();
      a.preload = "none";
      a.volume = volumeRef.current;
      a.addEventListener("pause", () => saveResumeRef.current());
      a.addEventListener("ended", () => {
        failRef.current = 0;
        loadTrack(idxRef.current + 1, true);
      });
      a.addEventListener("error", () => {
        failRef.current += 1;
        if (failRef.current >= tracks.length) {
          // A full pass of failures — stop quietly instead of looping
          // error skips forever.
          try { a.pause(); } catch { /* ignore */ }
          return;
        }
        loadTrack(idxRef.current + 1, true);
      });
      a.addEventListener("playing", () => { failRef.current = 0; });
      audioRef.current = a;
      return a;
    } catch { return null; }
  }

  function loadTrack(idx: number, autoplay: boolean, resumeAt = 0) {
    const a = ensureAudio();
    if (!a || tracks.length === 0) return;
    const next = ((idx % tracks.length) + tracks.length) % tracks.length;
    const track = tracks[next];
    if (!track) return;
    idxRef.current = next;
    try {
      a.src = track.url;
      a.volume = volumeRef.current;
      if (resumeAt > 0) {
        // E3: seek once metadata lands. A saved position at/past the
        // track's end means the track finished while saved — advance
        // to the next track at 0 instead of seeking into the void.
        const onMeta = () => {
          a.removeEventListener("loadedmetadata", onMeta);
          try {
            if (Number.isFinite(a.duration) && a.duration > 0 && resumeAt >= a.duration - 0.25) {
              loadTrack(next + 1, autoplay);
              return;
            }
            a.currentTime = resumeAt;
          } catch { /* seek is best-effort */ }
        };
        a.addEventListener("loadedmetadata", onMeta);
      }
      if (autoplay) {
        const p = a.play();
        if (p) p.catch(() => { /* blocked — a later tap retries */ });
      }
    } catch { /* BGM must never break the app */ }
  }

  function tryStart() {
    if (!onRef.current) return;
    if (!splashGoneRef.current) {
      // Self-heal: if the splash node is already gone, the gate is met
      // even if the observer callback has not run yet.
      try {
        if (!document.querySelector(".ffs-root")) splashGoneRef.current = true;
      } catch { splashGoneRef.current = true; }
    }
    if (!tappedRef.current || !splashGoneRef.current) return;
    const a = ensureAudio();
    if (!a) return;
    try {
      if (!startedRef.current) {
        startedRef.current = true;
        failRef.current = 0;
        // E3: on a reload, resume the saved track + position (matched
        // by track URL, so an admin-changed playlist just starts
        // normally). Fresh launches never see session state to resume.
        if (isReloadNav()) {
          const r = readResume();
          if (r) {
            const found = tracks.findIndex((t) => t.url === r.url);
            if (found >= 0) {
              loadTrack(found, true, r.t);
              return;
            }
          }
        }
        loadTrack(0, true);
        return;
      }
      if (a.paused) {
        a.volume = volumeRef.current;
        const p = a.play();
        if (p) p.catch(() => { /* ignore */ });
      }
    } catch { /* ignore */ }
  }

  // Mount-once gate wiring: first-tap + splash-removal watchers and the
  // visibility pause/resume. All mutable state flows through refs, so
  // the first render's closures stay correct for the engine's life.
  useEffect(() => {
    const onPointerDown = () => {
      tappedRef.current = true;
      tryStart();
    };
    document.addEventListener("pointerdown", onPointerDown);
    let observer: MutationObserver | null = null;
    const checkSplash = () => {
      let present = false;
      try { present = !!document.querySelector(".ffs-root"); } catch { present = false; }
      if (!present) {
        splashGoneRef.current = true;
        if (observer) { observer.disconnect(); observer = null; }
        tryStart();
      }
    };
    checkSplash();
    if (!splashGoneRef.current) {
      try {
        observer = new MutationObserver(checkSplash);
        observer.observe(document.body, { childList: true });
      } catch { splashGoneRef.current = true; }
    }
    const onVis = () => {
      const a = audioRef.current;
      if (document.hidden) {
        saveResumeRef.current();
        wasPlayingRef.current = !!a && !a.paused;
        if (a) { try { a.pause(); } catch { /* ignore */ } }
      } else if (wasPlayingRef.current && onRef.current) {
        wasPlayingRef.current = false;
        tryStart();
      }
    };
    document.addEventListener("visibilitychange", onVis);
    // E3: keep the resume point fresh — every 3s while playing, and a
    // final save as the page goes away (a refresh fires pagehide).
    const saveTick = window.setInterval(() => {
      const a = audioRef.current;
      if (a && !a.paused) saveResumeRef.current();
    }, 3000);
    const onPageHide = () => saveResumeRef.current();
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("visibilitychange", onVis);
      window.clearInterval(saveTick);
      window.removeEventListener("pagehide", onPageHide);
      if (observer) observer.disconnect();
      const a = audioRef.current;
      if (a) { try { a.pause(); } catch { /* ignore */ } }
      audioRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Popover closes on any pointerdown outside the control.
  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: PointerEvent) => {
      const w = wrapRef.current;
      if (w && e.target instanceof Node && !w.contains(e.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDocDown);
    return () => document.removeEventListener("pointerdown", onDocDown);
  }, [open ]);

  const toggleOn = (next: boolean) => {
    setOn(next);
    onRef.current = next;
    try { localStorage.setItem("ffl-bgm-on", next ? "1" : "0"); } catch { /* ignore */ }
    if (!next) {
      const a = audioRef.current;
      if (a) { try { a.pause(); } catch { /* ignore */ } }
    } else {
      // The toggle tap is itself a user interaction.
      tappedRef.current = true;
      tryStart();
    }
  };

  const changeVolume = (v: number) => {
    const clamped = Math.min(1, Math.max(0, v));
    setVolume(clamped);
    volumeRef.current = clamped;
    try { localStorage.setItem("ffl-bgm-volume", String(clamped)); } catch { /* ignore */ }
    const a = audioRef.current;
    if (a) { try { a.volume = clamped; } catch { /* ignore */ } }
  };

  // Popover opens toward the screen interior from wherever the button
  // is parked: above the button normally, below it when parked near
  // the top; right-aligned normally, left-aligned near the left edge.
  const popPlace = pos
    ? `${pos.y < 200 ? "top-14" : "bottom-14"} ${pos.x + 244 <= (typeof window !== "undefined" ? window.innerWidth : 390) ? "left-0" : "right-0"}`
    : "bottom-14 right-0";
  return (
    <div ref={wrapRef} className={pos ? "fixed z-40" : "fixed bottom-24 right-3 z-40"}
      style={pos ? { left: pos.x, top: pos.y } : undefined}>
      {open && (
        <div className={`pop-enter absolute ${popPlace} w-60 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 shadow-[0_10px_24px_rgba(2,6,23,0.55)]`}>
          <div className="flex items-center gap-2">
            <span className="flex-1 font-bold">🎵 {L(lang, "သီချင်း", "Music")}</span>
            <button type="button" role="switch" aria-checked={on} aria-label={L(lang, "သီချင်း ဖွင့်/ပိတ်", "Music on/off")}
              className={`relative h-6 w-11 shrink-0 rounded-full ${on ? "bg-[#e9c767]" : "border border-[var(--border)] bg-[var(--surface-alt)]"}`}
              onClick={() => toggleOn(!on)}>
              <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow ${on ? "left-[22px]" : "left-0.5"}`} />
            </button>
          </div>
          <div className="mt-3 flex items-center gap-2">
            <span aria-hidden="true">🔊</span>
            <input type="range" min={0} max={100} value={Math.round(volume * 100)}
              aria-label={L(lang, "အသံ အတိုးအလျှော့", "Volume")}
              className="h-2 min-w-[160px] flex-1 cursor-pointer"
              style={{ accentColor: "var(--accent)" }}
              onChange={(e) => changeVolume(Number(e.target.value) / 100)} />
          </div>
        </div>
      )}
      <button type="button" aria-label={L(lang, "နောက်ခံ သီချင်း (ဆွဲရွှေ့လို့ ရပါတယ်)", "Background music (drag to move)")} aria-expanded={open}
        className="neon-btn flex h-11 w-11 cursor-grab items-center justify-center rounded-full border border-[var(--gold)] bg-[var(--surface)] text-[19px] shadow-[0_8px_20px_rgba(2,6,23,0.5)] active:cursor-grabbing"
        style={{ touchAction: "none" }}
        onPointerDown={onBtnPointerDown}
        onPointerMove={onBtnPointerMove}
        onPointerUp={onBtnPointerUp}
        onPointerCancel={onBtnPointerUp}
        onClick={() => {
          if (suppressClickRef.current) { suppressClickRef.current = false; return; }
          setOpen((v) => !v);
        }}>
        🎵
      </button>
    </div>
  );
}

/* Refresh restore (E2): the current primary view is persisted in
 * sessionStorage ONLY — a reload in the same tab/session restores the
 * tab (and the open match room, when it still exists), while a genuinely
 * fresh launch is a new session and starts on Home exactly as before. */
const VIEW_TABS: Tab[] = ["home", "challenge", "tournament", "diamond", "chat", "wallet", "more"];
const VIEW_SECTIONS: MoreSection[] = ["menu", "profile", "team", "leaderboard", "referral", "notifications", "history", "admin", "gsetup", "help", "recovery", "about", "terms", "privacy", "contact"];
function readSavedView(): { tab: Tab; section: MoreSection; challengeGame: ChallengeGame; openMatchId: number | null } | null {
  try {
    const raw = sessionStorage.getItem("ffl-view");
    if (!raw) return null;
    const v = JSON.parse(raw) as { tab?: unknown; section?: unknown; challengeGame?: unknown; openMatchId?: unknown };
    const tab = VIEW_TABS.includes(v.tab as Tab) ? (v.tab as Tab) : "home";
    const section = VIEW_SECTIONS.includes(v.section as MoreSection) ? (v.section as MoreSection) : "menu";
    const challengeGame: ChallengeGame = v.challengeGame === "hook" ? "hook" : "mlbb";
    const openMatchId = typeof v.openMatchId === "number" && Number.isFinite(v.openMatchId) && v.openMatchId > 0 ? v.openMatchId : null;
    return { tab, section, challengeGame, openMatchId };
  } catch { return null; }
}

export function App() {
  const qc = useQueryClient();
  const [lang, setLang] = useState<Lang>(() => (localStorage.getItem("mlbb-lang") as Lang) || "my");
  const [playerId, setPlayerId] = useState<number | null>(() => {
    const v = localStorage.getItem("mlbb-player-id");
    return v ? Number(v) : null;
  });
  const [savedView] = useState(readSavedView);
  const [tab, setTab] = useState<Tab>(savedView?.tab ?? "home");
  const [section, setSection] = useState<MoreSection>(savedView?.section ?? "menu");
  // Batch 55: which stake game the Challenge tab shows — MLBB 1v1–5v5
  // or Hook Duel (the Home Hook tile lands on "hook" via go()).
  const [challengeGame, setChallengeGame] = useState<ChallengeGame>(savedView?.challengeGame ?? "mlbb");
  const [openMatchId, setOpenMatchId] = useState<number | null>(savedView?.openMatchId ?? null);
  const restoredMatchRef = useRef<number | null>(savedView?.openMatchId ?? null);
  // Persist the current view as it changes (sessionStorage only).
  useEffect(() => {
    try { sessionStorage.setItem("ffl-view", JSON.stringify({ tab, section, challengeGame, openMatchId })); } catch { /* ignore */ }
  }, [tab, section, challengeGame, openMatchId]);
  // Guard: a restored match room whose match no longer exists (or is no
  // longer visible to this viewer) falls back to the restored tab —
  // never a stuck or blank screen.
  useEffect(() => {
    const mid = restoredMatchRef.current;
    if (!mid) return;
    restoredMatchRef.current = null;
    api.getMatch({ match_id: mid, player_id: playerId ?? 0 })
      .then((r) => { if (!r.match) setOpenMatchId(null); })
      .catch(() => { /* keep the room; its own polling resolves state */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Batch 14 (C6): the spectator Playing view replaces Home while open.
  const [playingOpen, setPlayingOpen] = useState(false);
  // Batch 13: challenge-invite routing — ChallengeView watches this
  // signal and opens its lobby overlay for the given challenge.
  const [lobbySignal, setLobbySignal] = useState<{ id: number; nonce: number } | null>(null);

  const boot = useQuery({
    queryKey: ["bootstrap", playerId],
    queryFn: () => api.getBootstrap({ player_id: playerId }),
    refetchInterval: 8000,
  });
  const me = boot.data?.current_player ?? null;
  const players = boot.data?.players ?? [];
  const settings = boot.data?.settings;

  useEffect(() => {
    localStorage.setItem("mlbb-lang", lang);
  }, [lang]);
  useEffect(() => {
    if (playerId) localStorage.setItem("mlbb-player-id", String(playerId));
  }, [playerId]);
  // Batch 20: push deep-link boot reader — a tapped push notification
  // opens /?push_match=… / ?push_challenge=… / ?push_dm=…; stash the
  // target once and strip the query so a reload never re-routes. The
  // routing effect below consumes the stash once signed in.
  useEffect(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const num = (v: string | null) => {
        const n = v ? Number(v) : NaN;
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      const m = num(q.get("push_match"));
      const c = num(q.get("push_challenge"));
      const d = num(q.get("push_dm"));
      if (m !== null || c !== null || d !== null) {
        sessionStorage.setItem("mlbb_push_target", JSON.stringify({ m, c, d }));
        window.history.replaceState(null, "", window.location.pathname + window.location.hash);
      }
    } catch { /* storage / URL unavailable */ }
  }, []);
  useEffect(() => {
    if (boot.data && playerId && !boot.data.current_player) { clearSession(); setPlayerId(null); }
  }, [boot.data, playerId]);
  // M4 (2026-12-08): an action that reports an expired / revoked session
  // makes api.ts clear the stored session and fire this event — return
  // to the login screen immediately instead of showing dead-end errors.
  useEffect(() => {
    const onExpired = () => { setPlayerId(null); qc.invalidateQueries(); };
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, [qc]);
  // The Owner lands DIRECTLY in the Admin dashboard after login / session
  // restore. Fires only when the signed-in identity changes (id/role), so
  // navigating away afterwards is never overridden by refetches. Other
  // staff keep the normal home with the Admin entry visible.
  useEffect(() => {
    if (me?.role === "owner") { setTab("more"); setSection("admin"); }
  }, [me?.id, me?.role]);
  useEffect(() => {
    if (!playerId) return;
    const t = setInterval(() => { api.heartbeat({ player_id: playerId }).catch(() => {}); }, 60000);
    return () => clearInterval(t);
  }, [playerId]);

  const notif = useQuery({
    queryKey: ["notifications", playerId],
    queryFn: () => api.listNotifications({ player_id: playerId! }),
    // Batch 43: a gated account's data actions reject server-side —
    // don't fire them at all while the link screen is up.
    enabled: !!playerId && !me?.gmail_gated,
    refetchInterval: 8000,
  });
  const unread = notif.data?.unread ?? 0;

  // Friend Chat (Batch 12): the conversation list doubles as the source
  // of the Chat nav entry's total-unread badge. The Owner never queries
  // it (admin-only shell, and the server rejects the Owner anyway).
  const [chatPartnerId, setChatPartnerId] = useState<number | null>(null);
  // Batch 13 Add.2: the shared player-summary popup target (a player id)
  // — one popup for the whole app, opened via SummaryCtx from avatars /
  // names on every player surface.
  const [summaryId, setSummaryId] = useState<number | null>(null);
  // Batch 13 Add.3 (Item 10): directed-challenge routing — set by the
  // "⚔️ 1v1 ချမယ်" entry points (DirectCtx), consumed by ChallengeView
  // which opens its wizard in directed mode for that friend.
  const [directSignal, setDirectSignal] = useState<{ id: number; name: string; nonce: number } | null>(null);
  // Batch 36: rules-page routing — set by the Challenge wizard's
  // rules prompt ("မဖတ်ရသေးဘူး"), consumed once by HomeView which
  // opens its Rules page.
  const [rulesSignal, setRulesSignal] = useState<{ nonce: number } | null>(null);
  const dmConv = useQuery({
    queryKey: ["dmConversations", playerId],
    queryFn: () => api.listConversations({ player_id: playerId! }),
    enabled: !!playerId && !!me && me.role !== "owner" && !me.gmail_gated,
    refetchInterval: 8000,
  });
  const dmUnread = dmConv.data?.total_unread ?? 0;

  /* ----- Invitee popup (Batch 11) -----
   * Only type "invite" notifications popup. The FIRST notifications
   * payload after (re)login sets the baseline — invites already there
   * never popup. A later invite (id outside the baseline, invite_info
   * present) shows the popup exactly once: acting on it or dismissing
   * records the id in a localStorage handled-set, so it never returns
   * on later polls or reloads. */
  type InviteInfo = {
    inviter_id: number;
    inviter_name: string;
    inviter_avatar_url: string;
    inviter_avatar_color: string;
    team_size: number;
    arena: string;
    hero_rule: string;
  };
  const [invitePopup, setInvitePopup] = useState<{ id: number; match_id: number | null; challenge_id: number | null; invite_info: InviteInfo } | null>(null);
  const inviteBaselineRef = useRef<Set<number> | null>(null);
  const inviteHandledRef = useRef<Set<number> | null>(null);
  if (inviteHandledRef.current === null) {
    try {
      inviteHandledRef.current = new Set(JSON.parse(localStorage.getItem("mlbb-invite-handled") ?? "[]") as number[]);
    } catch { inviteHandledRef.current = new Set(); }
  }
  const markInviteHandled = (id: number) => {
    inviteHandledRef.current?.add(id);
    try {
      localStorage.setItem("mlbb-invite-handled", JSON.stringify([...(inviteHandledRef.current ?? [])]));
    } catch { /* storage unavailable */ }
  };
  useEffect(() => { inviteBaselineRef.current = null; setInvitePopup(null); }, [playerId]);
  useEffect(() => {
    const list = notif.data?.notifications;
    if (!list) return;
    const invites = list.filter((n) => n.type === "invite" && n.invite_info && (n.match_id || n.challenge_id));
    if (inviteBaselineRef.current === null) {
      inviteBaselineRef.current = new Set(invites.map((n) => n.id));
      return;
    }
    if (invitePopup) return;
    const fresh = invites.find(
      (n) => !inviteBaselineRef.current!.has(n.id) && !inviteHandledRef.current?.has(n.id),
    );
    if (fresh?.invite_info)
      setInvitePopup({ id: fresh.id, match_id: fresh.match_id, challenge_id: fresh.challenge_id, invite_info: fresh.invite_info });
  }, [notif.data, invitePopup]);

  /* ----- PWA install prompt + browser push (local notifications) ----- */
  // Batch 17: the beforeinstallprompt event lives in ONE centralized
  // store (client/src/install.tsx), registered once at app entry. This
  // component only READS it — never a second copy of the event.
  const installState = useInstallPrompt();
  const [pushOn, setPushOn] = useState(() => localStorage.getItem("mlbb-push") === "1");
  // Batch 20: true when a live PushManager subscription is registered
  // with the server — server push then covers notifications even with
  // the app fully closed, and the local tab fallback stays silent.
  const [realPush, setRealPush] = useState(false);
  const lastPushIdRef = useRef(0);
  useEffect(() => {
    // Local fallback only: with realPush the server push delivers (no
    // duplicates). It still covers browsers where PushManager is
    // unsupported but Notification exists.
    if (!pushOn || realPush || !notif.data || typeof Notification === "undefined") return;
    if (Notification.permission !== "granted") return;
    const newest = notif.data.notifications[0];
    if (!newest) return;
    if (lastPushIdRef.current === 0) { lastPushIdRef.current = newest.id; return; }
    if (newest.id > lastPushIdRef.current) {
      lastPushIdRef.current = newest.id;
      if (document.hidden) {
        try { new Notification(newest.title, { body: newest.body }); } catch { /* blocked */ }
      }
    }
  }, [notif.data, pushOn, realPush]);
  const enablePush = async () => {
    if (typeof Notification === "undefined") return;
    if (pushSupport() === "ok") {
      const perm = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
      if (perm !== "granted") return;
      const vapidKey = boot.data?.vapid_public_key ?? "";
      if (vapidKey) {
        const sub = await subscribePush(vapidKey);
        if (sub) {
          if (me) {
            await api.pushSubscribe({
              player_id: me.id,
              endpoint: sub.endpoint,
              p256dh: sub.keys.p256dh,
              auth: sub.keys.auth,
              user_agent: navigator.userAgent,
            }).catch(() => null);
          }
          try { localStorage.setItem("mlbb-push", "1"); } catch { /* ignore */ }
          setPushOn(true);
          setRealPush(true);
          return;
        }
      }
      // Granted but subscribe/key unavailable: fall back to the local
      // tab behaviour so the player still gets background-tab alerts.
      try { localStorage.setItem("mlbb-push", "1"); } catch { /* ignore */ }
      setPushOn(true);
      return;
    }
    // PushManager unsupported: previous local behaviour.
    const perm = await Notification.requestPermission().catch(() => "denied" as NotificationPermission);
    if (perm === "granted") { localStorage.setItem("mlbb-push", "1"); setPushOn(true); }
  };
  const disablePush = async () => {
    try {
      const sub = await currentPushSubscription();
      if (sub) {
        if (me) {
          // Best-effort server unbind — never blocks the local teardown.
          void api.pushUnsubscribe({ player_id: me.id, endpoint: sub.endpoint }).catch(() => {});
        }
        await sub.unsubscribe().catch(() => false);
      }
    } catch { /* ignore */ }
    try { localStorage.removeItem("mlbb-push"); } catch { /* ignore */ }
    setPushOn(false);
    setRealPush(false);
  };
  // On mount: an existing subscription + the enabled flag means server
  // push is already live — silence the local fallback immediately.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        if (localStorage.getItem("mlbb-push") !== "1") return;
        const sub = await currentPushSubscription();
        if (!cancelled && sub) setRealPush(true);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, []);
  // Boot self-heal: while signed in with push enabled + permission
  // granted, make sure a subscription exists and is (re)bound to this
  // player (covers browser-side subscription rotation and signing in
  // on a browser that was bound to another player). Once per player
  // id per mount.
  const pushHealedForRef = useRef<number | null>(null);
  useEffect(() => {
    if (!me) return;
    if (pushHealedForRef.current === me.id) return;
    let flag = "";
    try { flag = localStorage.getItem("mlbb-push") ?? ""; } catch { /* ignore */ }
    if (flag !== "1") return;
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    if (pushSupport() !== "ok") return;
    const vapidKey = boot.data?.vapid_public_key ?? "";
    if (!vapidKey) return;
    pushHealedForRef.current = me.id;
    const player = me;
    (async () => {
      const sub = await subscribePush(vapidKey);
      if (!sub) return;
      await api.pushSubscribe({
        player_id: player.id,
        endpoint: sub.endpoint,
        p256dh: sub.keys.p256dh,
        auth: sub.keys.auth,
        user_agent: navigator.userAgent,
      }).catch(() => null);
      setRealPush(true);
    })();
  }, [me, boot.data?.vapid_public_key]);
  const myMatches = useQuery({
    queryKey: ["myMatches", playerId],
    queryFn: () => api.myMatches({ player_id: playerId! }),
    enabled: !!playerId,
    refetchInterval: 8000,
  });
  const activeMine = myMatches.data?.matches.filter((m) => ["ready_check", "live", "result_pending", "disputed"].includes(m.status)) ?? [];

  const go = (t: string, sec?: string) => {
    setOpenMatchId(null);
    setPlayingOpen(false);
    setTab(t as Tab);
    if (t === "more") setSection((sec as MoreSection) ?? "menu");
    // Batch 55: the Challenge tab's game switch — only the Home Hook
    // tile passes sec "hook"; every other Challenge entry (bottom nav,
    // Home challenge tile, latest matches) lands on MLBB 1v1–5v5.
    if (t === "challenge") setChallengeGame(sec === "hook" ? "hook" : "mlbb");
    window.scrollTo({ top: 0 });
  };
  const openMatch = (id: number) => { setOpenMatchId(id); window.scrollTo({ top: 0 }); };
  // Batch 13: a challenge invite lands on the Challenge tab with that
  // lobby's overlay open (honest "no longer available" state inside if
  // the challenge is already gone / accepted).
  const openLobbyInvite = (challengeId: number) => {
    setOpenMatchId(null);
    setTab("challenge");
    setChallengeGame("mlbb");
    setLobbySignal({ id: challengeId, nonce: Date.now() });
    window.scrollTo({ top: 0 });
  };
  // Batch 36: the creation wizard's "မဖတ်ရသေးဘူး" (haven't read the
  // rules yet) lands on the Home tab's Rules page via the one-shot
  // signal HomeView consumes.
  const openRulesPage = () => {
    setOpenMatchId(null);
    setPlayingOpen(false);
    setTab("home");
    setRulesSignal({ nonce: Date.now() });
    window.scrollTo({ top: 0 });
  };
  // Friend-row "💬 Chat" buttons (Home search + Profile friends list)
  // land directly in that friend's conversation.
  const openChatWith = (partnerId: number) => {
    setChatPartnerId(partnerId);
    setOpenMatchId(null);
    setTab("chat");
    window.scrollTo({ top: 0 });
  };

  // Batch 20: consume the stashed push deep-link target once signed
  // in — routed exactly like an in-app notification tap. The stash is
  // removed before routing, so this runs once per stash.
  useEffect(() => {
    if (!me) return;
    let raw: string | null = null;
    try { raw = sessionStorage.getItem("mlbb_push_target"); } catch { /* ignore */ }
    if (!raw) return;
    try { sessionStorage.removeItem("mlbb_push_target"); } catch { /* ignore */ }
    try {
      const t = JSON.parse(raw) as { m: number | null; c: number | null; d: number | null };
      if (t.m) openMatch(t.m);
      else if (t.c) openLobbyInvite(t.c);
      else if (t.d) openChatWith(t.d);
    } catch { /* malformed stash — ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me?.id]);

  // Batch 13 Add.2: the summary opener handed to every surface through
  // context. Signed-out viewers get nothing (the action is session-
  // gated anyway) and your OWN avatar/name never opens the popup —
  // tapping yourself keeps today's behavior everywhere.
  const openSummary = (playerId: number) => {
    if (!me || !playerId || playerId === me.id) return;
    setSummaryId(playerId);
  };
  const summaryCtx = { openSummary };
  // Batch 13 Add.3 (Item 10): every "⚔️ 1v1 ချမယ်" entry point lands
  // here — close any popup/room, switch to the Challenge tab, and hand
  // ChallengeView the target friend via the nonce signal.
  const startDirectChallenge = (playerId: number, playerName: string) => {
    if (!me || !playerId || playerId === me.id) return;
    setSummaryId(null);
    setOpenMatchId(null);
    setTab("challenge");
    setChallengeGame("mlbb");
    setDirectSignal({ id: playerId, name: playerName, nonce: Date.now() });
    window.scrollTo({ top: 0 });
  };
  const directCtx = { startDirect: startDirectChallenge };
  const summaryEl = summaryId !== null && me ? (
    <PlayerSummaryPopup lang={lang} me={me} targetId={summaryId}
      onClose={() => setSummaryId(null)}
      openChat={openChatWith}
      onDirectChallenge={startDirectChallenge} />
  ) : null;

  // The one-time invitee popup: inviter's round avatar, "ဖိတ်ခေါ်ခံရသည်",
  // the inviter name and the shared match descriptor, with an
  // open-the-room action and a dismiss — both mark the invite handled.
  const invitePopupEl = invitePopup ? (
    <div className="fade-enter fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog" aria-label={L(lang, "ဖိတ်ခေါ်ခံရသည်", "You are invited")}>
      <div className="pop-enter w-full max-w-sm rounded-2xl border border-[#caa12f66] bg-[var(--surface)] p-4 text-center shadow-2xl">
        <div className="flex justify-center">
          <Avatar name={invitePopup.invite_info.inviter_name} color={invitePopup.invite_info.inviter_avatar_color} size={76} imageUrl={invitePopup.invite_info.inviter_avatar_url} />
        </div>
        <p className="mt-2 text-[17px] font-extrabold">📩 {L(lang, "ဖိတ်ခေါ်ခံရသည်", "You are invited")}</p>
        <p className="mt-1 font-bold">{invitePopup.invite_info.inviter_name}</p>
        <div className="mt-0.5 flex items-center justify-center gap-2">
          <RoleArtImg heroRule={invitePopup.invite_info.hero_rule} size={28} />
          <p className="font-semibold text-[#f3d27a]">{matchDescriptor(lang, invitePopup.invite_info)}</p>
        </div>
        <div className="mt-3 grid gap-2">
          <button type="button" className={`${btnPrimary} glow-cyan w-full py-2.5`}
            onClick={() => {
              const mid = invitePopup.match_id;
              const cid = invitePopup.challenge_id;
              markInviteHandled(invitePopup.id);
              setInvitePopup(null);
              if (mid) openMatch(mid);
              else if (cid) openLobbyInvite(cid);
            }}>
            🚪 {L(lang, "ဝင်ကြည့်မယ်", "Open the room")}
          </button>
          <button type="button" className={`${btnGhost} w-full`}
            onClick={() => { markInviteHandled(invitePopup.id); setInvitePopup(null); }}>
            {L(lang, "နောက်မှ", "Later")}
          </button>
        </div>
      </div>
    </div>
  ) : null;
  // Batch 32: right after a NEW account is created, ask the player to
  // enable phone notifications — the dismissible hint bar alone left
  // almost nobody subscribed (3 of 40 players on 2026-12-05). Returning
  // Google logins (isNew false) never trigger this. On iOS Web Push
  // only works from the Home-Screen-installed app, so an uninstalled
  // iPhone gets the install instruction instead of the enable button.
  const [signupPush, setSignupPush] = useState<Player | null>(null);
  const signupPushEl = signupPush ? (
    <div className="fade-enter fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4"
      role="dialog" aria-label={L(lang, "Noti ဖွင့်ထားမလား", "Enable notifications")}>
      <div className="pop-enter w-full max-w-sm rounded-2xl border border-[#caa12f66] bg-[var(--surface)] p-4 text-center shadow-2xl">
        <p className="text-[17px] font-extrabold">📲 {L(lang, "Noti ဖွင့်ထားမလား?", "Enable notifications?")}</p>
        {pushSupport() === "ok" ? (
          <>
            <p className="mt-1 text-[13px] text-[var(--dim)]">{L(lang, "ပွဲအခြေအနေ, ဖိတ်ခေါ်မှု, Point တွေကို phone noti နဲ့ ချက်ချင်း သိရမယ်။", "Get match updates, invites and points instantly as phone notifications.")}</p>
            <div className="mt-3 grid gap-2">
              <button type="button" className={`${btnPrimary} glow-cyan w-full py-2.5`}
                onClick={async () => { setSignupPush(null); await enablePush(); }}>
                🔔 {L(lang, "ဖွင့်မယ်", "Enable")}
              </button>
              <button type="button" className={`${btnGhost} w-full`} onClick={() => setSignupPush(null)}>
                {L(lang, "နောက်မှ", "Later")}
              </button>
            </div>
          </>
        ) : pushSupport() === "ios-install" ? (
          <>
            <p className="mt-1 text-[13px] text-[var(--dim)]">{L(lang, "iPhone မှာ phone noti ရဖို့ အရင် app ကို Home Screen ထဲ ထည့်ရမယ် — Safari မှာ Share → Add to Home Screen နှိပ်ပြီး app icon ကနေ ဖွင့်ပါ, အဲဒီမှာ noti ဖွင့်ဖို့ ထပ်မေးပါမယ်။", "On iPhone, phone notifications need the app on your Home Screen first — in Safari tap Share → Add to Home Screen, then open from the app icon and you'll be asked again.")}</p>
            <div className="mt-3 grid gap-2">
              <button type="button" className={`${btnPrimary} w-full py-2.5`} onClick={() => setSignupPush(null)}>
                {L(lang, "နားလည်ပြီ", "Got it")}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-1 text-[13px] text-[var(--dim)]">{L(lang, "ဒီ browser မှာ phone noti မရပါ — နောက် browser နဲ့ ဝင်ကြည့်ပါ။", "Phone notifications aren't available in this browser — try another browser.")}</p>
            <div className="mt-3 grid gap-2">
              <button type="button" className={`${btnPrimary} w-full py-2.5`} onClick={() => setSignupPush(null)}>
                {L(lang, "နားလည်ပြီ", "Got it")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  ) : null;
  const pickPlayer = (p: Player, isNew?: boolean) => { setPlayerId(p.id); qc.invalidateQueries(); if (isNew && !pushOn) setSignupPush(p); };

  /* ----- Batch 44: fully automatic updates -----
   * The page reloads itself onto a new deploy ONLY from this exact
   * safe state, derived from the shell's real state: signed in (not
   * the signup/login gate, not the Gmail-link gate, not the
   * profile-completion gate), the player shell (never the Owner
   * admin shell), the Home tab, no match room open (openMatchId),
   * no spectator Playing view, and no app-level popup on screen
   * (player summary / invite popup / signup push prompt). Danger
   * states the shell cannot see — voice call, result / dispute /
   * report forms, in-flight top-up / withdraw / diamond /
   * tournament submissions, open wizards and overlays — veto the
   * reload through the autoUpdate blocker registry, which
   * useAutoUpdate checks before every reload. No banner, no prompt,
   * no tap anywhere: see client/src/autoUpdate.ts. */
  const autoUpdateSafe =
    !!me &&
    me.role !== "owner" &&
    !me.gmail_gated &&
    !(me.role === "player" && (me.mlbb_id ?? "").trim() === "") &&
    tab === "home" &&
    openMatchId === null &&
    !playingOpen &&
    summaryId === null &&
    invitePopup === null &&
    signupPush === null &&
    chatPartnerId === null;
  useAutoUpdate(autoUpdateSafe);

  const isOwner = me?.role === "owner";

  // Batch 53: scriptless Google redirect return — /auth/google-landing
  // boots the app and renders the landing component instead of the
  // gate. Checked here (after all hooks) so the landing never flashes
  // the gate or the loading screen. Suffix match: production serves
  // the app at the domain root (exact path), while the artifact
  // preview origin serves it under a path prefix — both must render
  // the landing, and no other app path ends with this suffix.
  if (typeof window !== "undefined" && window.location.pathname.endsWith("/auth/google-landing")) {
    return (
      <>
        <ErrorToast />
        <GoogleLanding lang={lang} />
      </>
    );
  }

  // Batch 38 GATE: no valid session → ONLY the gate screens (minimal
  // landing / two-page signup / Google-only login). Every internal
  // view — home, challenges, leaderboard, wallet, rooms, profile,
  // tournaments, admin, the Rules page inside Home — renders only
  // below this point, with `me` set. While the first bootstrap is in
  // flight show a plain loading screen (a stored session resolves
  // into the app, never flashing the landing); a failed bootstrap
  // shows the retry state instead of the gate.
  if (!me) {
    if (boot.isPending) {
      return (
        <div className="min-h-screen text-[var(--text)]">
          <SafeAreaTopScrim backgroundColor="var(--bg)" />
          <p className="py-10 text-center text-[var(--dim)]">Loading…</p>
        </div>
      );
    }
    if (boot.isError || !boot.data || !settings) {
      return (
        <div className="min-h-screen text-[var(--text)]">
          <SafeAreaTopScrim backgroundColor="var(--bg)" />
          <ErrorToast />
          <div className="py-10 text-center">
            <p className="text-[#fb7185]">{L(lang, "ချိတ်ဆက်မှု ပြဿနာ ရှိပါတယ်", "Connection problem")}</p>
            <button type="button" className={`${btnPrimary} mt-3`} onClick={() => boot.refetch()}>{L(lang, "ပြန်ကြိုးစားရန်", "Retry")}</button>
          </div>
        </div>
      );
    }
    return (
      <>
        <ErrorToast />
        <GateScreen lang={lang} settings={settings} onToggleLang={() => setLang(lang === "my" ? "en" : "my")} onDone={pickPlayer} />
      </>
    );
  }

  // Batch 43 GATE: a past-grace unlinked account sees ONLY this
  // Gmail-link screen — no tabs, rooms, wallet or Admin — until it
  // links. The link control is the existing GoogleLinkRow (googleLogin
  // link mode with this account's own session); on success it
  // invalidates the queries, the refreshed bootstrap reports the
  // account linked and ungated, and the app opens by itself. Sign out
  // stays available so the screen is never a trap.
  if (me.gmail_gated) {
    return (
      <div className="min-h-screen text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <ErrorToast />
        <main className="mx-auto w-full max-w-md px-4 pb-10 pt-10">
          <div className="text-center">
            <p className="text-[34px]" aria-hidden="true">🔐</p>
            <h1 className="mt-2 text-[19px] font-extrabold">{L(lang, "Gmail ချိတ်ရန် လိုအပ်ပါတယ်", "Link your Gmail to continue")}</h1>
            <p className="mt-2 text-[13px] leading-relaxed text-[var(--dim)]">
              {L(lang,
                "သတိပေးချက် ရပြီး 7 ရက် ကျော်သွားလို့ app သုံးခွင့် ယာယီ ပိတ်ထားပါတယ်။ အောက်မှာ Google ချိတ်လိုက်ရင် အကောင့်, coin နဲ့ ပွဲမှတ်တမ်းတွေ အကုန် ဒီအတိုင်း ပြန်သုံးလို့ ရပါမယ် — ဘာမှ မပျက်ပါဘူး, အကောင့်လည်း မဖျက်ပါဘူး။",
                "The 7-day warning period has passed, so app access is paused for now. Link Google below and your account, coins and match history come back exactly as they were — nothing is lost and the account is not deleted.")}
            </p>
            <p className="mt-3 text-[13px] font-bold">{me.name}</p>
            <p className="text-[11px] text-[var(--dim)]">ID: {me.mlbb_id || "—"} • Server: {me.server_id || "—"}</p>
          </div>
          <GoogleLinkRow lang={lang} settings={settings} me={me} />
          <button type="button" className={`${btnGhost} mt-4 w-full`}
            onClick={() => { void api.logout({ player_id: me.id }).catch(() => {}); clearSession(); setPlayerId(null); qc.invalidateQueries(); }}>
            {L(lang, "အကောင့်မှ ထွက်မယ်", "Sign out")}
          </button>
        </main>
      </div>
    );
  }

  if (openMatchId && !isOwner) {
    return (
      <SummaryCtx.Provider value={summaryCtx}>
      <DirectCtx.Provider value={directCtx}>
        <ErrorToast />
        {invitePopupEl}
        {summaryEl}
        <RoomBoundary key={openMatchId} lang={lang} back={() => setOpenMatchId(null)}>
          <MatchRoom lang={lang} matchId={openMatchId} me={me} settings={settings} back={() => setOpenMatchId(null)} />
        </RoomBoundary>
      </DirectCtx.Provider>
      </SummaryCtx.Provider>
    );
  }

  // OWNER = ADMIN-ONLY SHELL (Batch 6 item 8): the Owner session renders
  // ONLY the Admin dashboard with its own section navigation — no player
  // bottom nav, no Home/Challenge/Wallet/Diamond/Profile player surfaces,
  // no floating rejoin pill, no match-room entry. Player actions are
  // additionally rejected server-side for the Owner role. Other staff
  // roles keep the normal player shell with a visible Admin entry.
  if (isOwner && me) {
    return (
      <div className="min-h-screen text-[var(--text)]">
        <SafeAreaTopScrim backgroundColor="var(--bg)" />
        <ErrorToast />
        <main className="mx-auto w-full max-w-3xl px-3 pb-10">
          <div className="flex items-center gap-2 py-3">
            <span className="shrink-0 rounded-full shadow-[0_0_0_2px_#e9c767,0_0_12px_rgba(233,199,103,0.55)]"><Avatar name={me.name} color={me.avatar_color} size={38} imageUrl={me.avatar_url} /></span>
            <div className="min-w-0 flex-1">
              <p className="truncate font-extrabold">{me.name}</p>
              <p className="text-[11px] text-[var(--dim)]">🛡️ {L(lang, "Admin အကောင့် — Admin dashboard ပဲ သုံးနိုင်ပါတယ်", "Admin account — dashboard only")}</p>
            </div>
            <button type="button" aria-label="Language" className="neon-btn rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 font-bold"
              onClick={() => setLang(lang === "my" ? "en" : "my")}>
              {lang === "my" ? "EN" : "မြန်မာ"}
            </button>
            <button type="button" className={btnDanger} onClick={() => { void api.logout({ player_id: me.id }).catch(() => {}); clearSession(); setPlayerId(null); qc.invalidateQueries(); }}>
              {L(lang, "Logout", "Log out")}
            </button>
          </div>
          {settings?.emergency && (
            <div className="mb-3 rounded-xl border border-red-400/50 bg-red-500/15 p-2.5 text-red-200">
              🚨 {L(lang, "Emergency mode ဖွင့်ထားပါတယ်", "Emergency mode is ON")}
            </div>
          )}
          {boot.isPending || !settings ? (
            <p className="py-10 text-center text-[var(--dim)]">Loading…</p>
          ) : (
            <AdminSection lang={lang} me={me} settings={settings} players={players} />
          )}
        </main>
      </div>
    );
  }

  const navItems: { id: Tab; label: string; icon: string; badge?: number }[] = [
    { id: "home", label: L(lang, "ပင်မ", "Home"), icon: I.home },
    { id: "challenge", label: L(lang, "စိန်ခေါ်", "Challenge"), icon: I.swords },
    { id: "tournament", label: L(lang, "ပြိုင်ပွဲ", "Tournament"), icon: I.trophy },
    { id: "diamond", label: L(lang, "Diamond", "Diamond"), icon: I.gem },
    { id: "chat", label: L(lang, "Chat", "Chat"), icon: I.chat, badge: dmUnread },
    { id: "wallet", label: L(lang, "ပိုက်ဆံ", "Wallet"), icon: I.wallet },
    { id: "more", label: L(lang, "နောက်ထပ်", "More"), icon: I.grid, badge: unread },
  ];
  const isStaff = !!me && ["owner", "admin", "moderator", "support"].includes(me.role);
  const showGSetup =
    !!me && !!settings && !settings.google_enabled && settings.google_setup_state !== "confirmed";
  // Batch 27 (Job 1): Recovery entry exists ONLY when the service is on
  // AND the configured username is valid — otherwise fully hidden.
  const recoveryCfg = boot.data?.recovery;
  const recoveryOk = !!recoveryCfg?.enabled && /^[A-Za-z0-9_]{5,32}$/.test(recoveryCfg.username ?? "");
  const moreMenu: { id: MoreSection; label: string; icon: string; badge?: number }[] = [
    { id: "profile", label: L(lang, "Profile", "Profile"), icon: I.users },
    { id: "team", label: L(lang, "Team စီမံရန်", "Teams"), icon: I.users },
    { id: "leaderboard", label: "Leaderboard", icon: I.chart },
    { id: "referral", label: L(lang, "Referral", "Referral"), icon: I.gift },
    { id: "notifications", label: L(lang, "အကြောင်းကြားချက်များ", "Notifications"), icon: I.bell, badge: unread },
    { id: "history", label: L(lang, "Match မှတ်တမ်း", "Match history"), icon: I.history },
    // NO admin surface for non-staff: the Admin entry exists ONLY for
    // owner/admin/moderator/support — plain players never see it.
    ...(isStaff ? [{ id: "admin" as MoreSection, label: "Admin Dashboard", icon: I.shield }] : []),
    // Pre-Owner bootstrap window: visible only while Google setup is
    // unconfirmed; disappears for everyone once confirmed.
    ...(showGSetup ? [{ id: "gsetup" as MoreSection, label: "Google Login Setup", icon: I.shield }] : []),
    ...(recoveryOk ? [{ id: "recovery" as MoreSection, label: "အကောင့်ပြန်ရယူရေး အကူအညီ", icon: I.help }] : []),
    { id: "help", label: L(lang, "အကူအညီ / Support", "Help / Support"), icon: I.help },
    // Batch 29: legitimacy pages — always present in this menu.
    // Batch 38: the shell itself is login-gated now, so guests never
    // reach this menu; the four views render for signed-in players.
    { id: "about", label: L(lang, "အကြောင်း", "About"), icon: I.info },
    { id: "terms", label: L(lang, "စည်းကမ်းများ", "Terms"), icon: I.doc },
    { id: "privacy", label: L(lang, "ကိုယ်ရေးအချက်အလက်", "Privacy"), icon: I.shield },
    { id: "contact", label: L(lang, "ဆက်သွယ်ရန်", "Contact"), icon: I.chat },
  ];

  // Batch 14 (C1) COMPLETION GATE: a plain player whose MLBB ID is
  // still empty (e.g. a pre-Batch-14 Google account created without
  // one) must complete the profile before using the app. Owner and
  // staff roles are NOT gated.
  const needsCompletion = !!me && me.role === "player" && (me.mlbb_id ?? "").trim() === "";

  const bellBtn = (
    <button type="button" aria-label="Notifications" className="neon-btn relative shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] p-2"
      onClick={() => go("more", "notifications")}>
      <Icon d={I.bell} className="h-5 w-5" />
      {unread > 0 && <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fb4d6d] px-0.5 text-[9px] font-bold text-white">{unread}</span>}
    </button>
  );
  const langBtn = (
    <button type="button" aria-label="Language" className="neon-btn shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 font-bold"
      onClick={() => setLang(lang === "my" ? "en" : "my")}>
      {lang === "my" ? "EN" : "မြန်မာ"}
    </button>
  );

  return (
    <SummaryCtx.Provider value={summaryCtx}>
    <DirectCtx.Provider value={directCtx}>
    <div className="min-h-screen text-[var(--text)]">
      <SafeAreaTopScrim backgroundColor="var(--bg)" />
      <ErrorToast />
      {invitePopupEl}
      {signupPushEl}
      {summaryEl}
      <main className="mx-auto w-full max-w-3xl px-3 pb-24">
        {/* Header — Batch 14 (C4): the SIGNED-IN header is two rows.
            Row 1: avatar + truncating name/ID block + bell + language.
            Row 2: the coin pill and (when set) Channel Join alone, so
            nothing overlaps or wraps internally at 360/390px. Batch 38:
            the shell only renders signed-in (the gate owns every
            signed-out screen), so the else branch below is unreachable
            legacy kept for safety. */}
        {me ? (
          <div className="py-3">
            <div className="flex items-center gap-2">
              <span className="shrink-0 rounded-full shadow-[0_0_0_2px_#e9c767,0_0_12px_rgba(233,199,103,0.55)]"><Avatar name={me.name} color={me.avatar_color} size={38} imageUrl={me.avatar_url} /></span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-extrabold">{me.name}</p>
                <p className="truncate text-[11px] text-[var(--dim)]">ID: {me.mlbb_id || "—"} • {me.rank}</p>
              </div>
              {bellBtn}
              {langBtn}
            </div>
            <div className="mt-1.5 flex items-center gap-2">
              <span className="shrink-0 whitespace-nowrap rounded-full border border-[#e9c767] bg-[#0b1437] px-2.5 py-1 font-bold text-[#f3d27a] shadow-[0_0_10px_rgba(233,199,103,0.35)]">🪙 {me.balance.toLocaleString()}</span>
              {/* Channel Join (Batch 12): renders ONLY when the admin has
                  saved a valid https channel link — plain external link,
                  no script surface. Empty setting = no button at all. */}
              {settings?.telegram_channel_url?.startsWith("https://") && (
                <a href={settings.telegram_channel_url} target="_blank" rel="noreferrer"
                  className="neon-btn shrink-0 whitespace-nowrap rounded-full border border-[#e8c766] bg-gradient-to-b from-[#2563eb] to-[#1e40af] px-2.5 py-1 text-[12px] font-bold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.35)]">
                  📣 Channel Join ရန်
                </a>
              )}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 py-3">
            <p className="flex-1 font-extrabold">🎮 Fight for Legendary</p>
            {bellBtn}
            {langBtn}
          </div>
        )}

        {/* Batch 17: slim install bar — in normal flow directly UNDER
            the header (the header itself is unchanged), same component
            on the logged-out landing and the logged-in shell. It hides
            itself permanently once the app is installed or dismissed. */}
        <InstallBar />

        {settings?.emergency && (
          <div className="mb-3 rounded-xl border border-red-400/50 bg-red-500/15 p-2.5 text-red-200">
            🚨 {L(lang, "Emergency mode ဖွင့်ထားပါတယ် — challenge အသစ်၊ match လက်ခံတာနဲ့ wallet transaction တွေ ယာယီ ရပ်ထားပါတယ်။ Active match data မပျက်ပါ။", "Emergency mode is ON — new challenges, accepts and wallet transactions are paused. Active match data is safe.")}
          </div>
        )}
        {settings?.maintenance && me && !["owner", "admin", "moderator", "support"].includes(me.role) ? (
          <div className={`${cardCls} mt-6 text-center`}>
            <p className="text-[30px]">🛠️</p>
            <p className="mt-1 font-extrabold">{L(lang, "ပြုပြင်နေပါတယ်", "Under maintenance")}</p>
            <p className="mt-1 text-[var(--dim)]">{L(lang, "Website ကို ပြုပြင်နေပါတယ်။ ခဏနေ ပြန်လာပါ။ Admin တွေက dashboard ကို ဆက်သုံးနိုင်ပါတယ်။", "The site is being maintained. Please come back soon. Admins can still use the dashboard.")}</p>
          </div>
        ) : boot.isPending ? (
          <p className="py-10 text-center text-[var(--dim)]">Loading…</p>
        ) : boot.isError || !boot.data || !settings ? (
          <div className="py-10 text-center">
            <p className="text-[#fb7185]">{L(lang, "ချိတ်ဆက်မှု ပြဿနာ ရှိပါတယ်", "Connection problem")}</p>
            <button type="button" className={`${btnPrimary} mt-3`} onClick={() => boot.refetch()}>{L(lang, "ပြန်ကြိုးစားရန်", "Retry")}</button>
          </div>
        ) : needsCompletion && me ? (
          <div className="mt-4">
            <GoogleCompleteForm lang={lang} settings={settings} profileMe={me} />
          </div>
        ) : (
          <>
            {activeMine.length > 0 && tab !== "home" && (
              <button type="button" className="neon-btn glow-magenta mb-3 w-full rounded-xl bg-fuchsia-500/20 p-2.5 text-left font-bold text-fuchsia-200"
                onClick={() => openMatch(activeMine[0]!.id)}>
                ⚔️ {L(lang, "သင့် active match ရှိပါတယ်", "You have an active match")} — {activeMine[0]!.code} ({activeMine[0]!.status.replace(/_/g, " ")}) ›
              </button>
            )}
            <div key={openMatchId ? "match" : playingOpen ? "playing" : tab} className="view-enter">
            {tab === "home" && playingOpen && (
              <PlayingView lang={lang} me={me} back={() => setPlayingOpen(false)} openMatch={openMatch} />
            )}
            {tab === "home" && !playingOpen && (
              <>
                <HomeView lang={lang} boot={boot.data} me={me} go={go} openChat={openChatWith} openPlaying={() => setPlayingOpen(true)} rulesSignal={rulesSignal} onRulesSignal={() => setRulesSignal(null)} />
                {/* Batch 38: the guest RegisterForm + Batch 29 guest
                    footer that used to render here are gone — the gate
                    above owns every signed-out screen now, so Home only
                    ever renders for a signed-in player. */}
                {activeMine.length > 0 && (
                  <>
                    <SectionTitle>⚔️ {L(lang, "ကျွန်ုပ်၏ Active Match များ", "My active matches")}</SectionTitle>
                    <div className="grid gap-2">
                      {activeMine.map((m) => (
                        <button key={m.id} type="button" onClick={() => openMatch(m.id)} className={`${cardCls} neon-btn w-full text-left`}>
                          <span className="flex items-center gap-2">
                            <RoleArtImg heroRule={m.hero_rule} settings={settings} size={30} />
                            <span className="block text-[15px] font-extrabold">{matchDescriptor(lang, m)}</span>
                          </span>
                          <b>{m.code}</b> vs {m.player_a.id === me?.id ? m.player_b.name : m.player_a.name} • 🪙 {m.stake} • <StatusChip status={m.status} />
                          <span className="mt-2 inline-block rounded-lg border border-[#e8c766] bg-gradient-to-b from-[#2563eb] to-[#1e40af] px-3 py-1.5 text-[12px] font-extrabold text-white">⚔️ {L(lang, "ပွဲထဲဝင်မယ်", "Enter match")} ›</span>
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
            {tab === "challenge" && <ChallengeHub game={challengeGame} setGame={setChallengeGame} lang={lang} me={me} settings={settings} openMatch={openMatch} openCount={boot.data.stats.open_challenges} lobbySignal={lobbySignal} directSignal={directSignal} openRules={openRulesPage} />}
            {tab === "tournament" && <TournamentView lang={lang} me={me} settings={settings} />}
            {tab === "diamond" && <DiamondView lang={lang} me={me} settings={settings} diamondPackages={boot.data.diamond_packages} diamondOrders={boot.data.diamond_orders} go={go} />}
            {tab === "chat" && <ChatView lang={lang} me={me} settings={settings} initialPartnerId={chatPartnerId} onPartnerOpened={() => setChatPartnerId(null)} />}
            {tab === "wallet" && <WalletView lang={lang} me={me} settings={settings} />}
            {tab === "more" && (
              <div className="relative">
                <ScreenBackdrop src={section === "leaderboard" ? pageArtSrc(settings, "leaderboard_bg", hero1) : backdropArenaArt} opacity={0.4} />
                <div className="relative">
                {section === "menu" && (
                  <div className="grid gap-2">
                    <SectionTitle>{L(lang, "နောက်ထပ်", "More")}</SectionTitle>
                    {moreMenu.map((item) => (
                      <button key={item.id} type="button" onClick={() => setSection(item.id)}
                        className={`${cardCls} neon-btn flex w-full items-center gap-3 text-left`}>
                        {/* Batch 21 (D): per-section icon chip tints —
                            Profile gold, Team blue, Leaderboard purple,
                            Referral rose, Notifications amber, History
                            slate-blue, Admin violet, Support teal. */}
                        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${({ profile: "bg-amber-400/15 text-[#f3d27a]", team: "bg-sky-400/15 text-sky-300", leaderboard: "bg-fuchsia-400/15 text-fuchsia-300", referral: "bg-rose-400/15 text-rose-300", notifications: "bg-amber-400/15 text-amber-300", history: "bg-indigo-400/15 text-indigo-300", admin: "bg-violet-400/15 text-violet-300", gsetup: "bg-violet-400/15 text-violet-300", help: "bg-teal-400/15 text-teal-300", recovery: "bg-sky-400/15 text-sky-300", about: "bg-amber-400/15 text-[#f3d27a]", terms: "bg-indigo-400/15 text-indigo-300", privacy: "bg-emerald-400/15 text-emerald-300", contact: "bg-sky-400/15 text-sky-300" } as Record<string, string>)[item.id] ?? "bg-[var(--surface-alt)] text-[#f3d27a]"}`}><Icon d={item.icon} /></span>
                        <span className="flex-1 font-bold">{item.label}</span>
                        {item.badge ? <span className="rounded-full bg-[#fb4d6d] px-2 py-0.5 text-[10px] font-bold text-white">{item.badge}</span> : null}
                        <span className="text-[var(--dim)]">›</span>
                      </button>
                    ))}
                    <div className="mt-2 grid gap-2">
                      {installState.prompt && (
                        <button type="button" className={`${btnPrimary} glow-cyan w-full`}
                          onClick={async () => { await promptInstall(); }}>
                          📲 {L(lang, "App အဖြစ် Install လုပ်ရန် (PWA)", "Install as app (PWA)")}
                        </button>
                      )}
                      {pushOn ? (
                        <div className="flex items-center justify-center gap-2">
                          <p className="text-center text-[11px] text-emerald-300">
                            🔔 {L(lang, "Push ဖွင့်ထားပါတယ် ✓", "Push is on ✓")}{!realPush && L(lang, " (tab ဖွင့်ထားချိန်သာ)", " (only while the tab is open)")}
                          </p>
                          <button type="button" className={`${btnGhost} shrink-0 px-2 py-1 text-[11px]`} onClick={disablePush}>
                            {L(lang, "ပိတ်မယ်", "Turn off")}
                          </button>
                        </div>
                      ) : pushSupport() === "unsupported" ? (
                        <p className="text-center text-[11px] text-[var(--dim)]">🔔 Push notification ဒီ browser မှာ မရပါ</p>
                      ) : pushSupport() === "ios-install" ? (
                        <p className="text-center text-[11px] text-[var(--dim)]">🔔 Push ရဖို့ အရင် app ကို Home Screen မှာ install လုပ်ပါ</p>
                      ) : typeof Notification !== "undefined" && Notification.permission === "denied" ? (
                        <p className="text-center text-[11px] text-[var(--dim)]">🔔 Noti ပိတ်ထားပါတယ် — browser/phone setting မှာ ခွင့်ပြုပေးပါ</p>
                      ) : (
                        <button type="button" className={`${btnGhost} w-full`} onClick={enablePush}>
                          🔔 {L(lang, "Push notification ဖွင့်ရန်", "Enable push notifications")}
                        </button>
                      )}
                    </div>
                    <p className="mt-2 text-center text-[11px] text-[var(--dim)]">
                      Fight for Legendary • Terms/Privacy v{settings.terms_version} • Rules v{settings.rules_version} • PWA — {L(lang, "ဖုန်း home screen မှာ app လို ထည့်သုံးနိုင်ပါတယ် (Install ခလုတ် မပေါ်ရင် browser menu → Add to Home Screen)", "add to home screen to use like an app (or browser menu → Add to Home Screen)")}
                    </p>
                    {/* Batch 29 footer: verbatim disclaimer + links to the
                        four legitimacy pages, on a solid card so the text
                        never sits over the wallpaper. */}
                    <div className={`${cardCls} mt-3 text-center`}>
                      <p className="text-[12px] leading-relaxed text-slate-200">{DISCLAIMER_EN}</p>
                      <div className="mt-2.5 flex flex-wrap items-center justify-center gap-2">
                        {([["about", L(lang, "အကြောင်း", "About")], ["terms", L(lang, "စည်းကမ်းများ", "Terms")], ["privacy", L(lang, "ကိုယ်ရေးအချက်အလက်", "Privacy")], ["contact", L(lang, "ဆက်သွယ်ရန်", "Contact")]] as [MoreSection, string][]).map(([id, label]) => (
                          <button key={id} type="button" className={`${btnGhost} px-3 py-1.5 text-[12px]`} onClick={() => setSection(id)}>
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
                {section !== "menu" && (
                  <button type="button" className={`${btnGhost} mb-2`} onClick={() => setSection("menu")}>
                    ‹ {L(lang, "နောက်သို့", "Back")}
                  </button>
                )}
                {section === "profile" && <ProfileSection lang={lang} me={me} players={players} settings={settings} switchPlayer={(id) => { if (id === 0) { /* Batch 20: unbind this browser's push endpoint from the signing-out player BEFORE the session is cleared (fire-and-forget; the browser subscription itself is left intact). */ const pid = playerId; if (pid) { void localPushEndpoint().then((ep) => { if (ep) void api.pushUnsubscribe({ player_id: pid, endpoint: ep }).catch(() => {}); }).catch(() => {}); } clearSession(); setPlayerId(null); } else setPlayerId(id); qc.invalidateQueries(); }} onRegistered={pickPlayer} openChat={openChatWith} />}
                {section === "team" && <TeamSection lang={lang} me={me} players={players} />}
                {section === "leaderboard" && <LeaderboardSection lang={lang} me={me} settings={settings} />}
                {section === "referral" && <ReferralSection lang={lang} me={me} />}
                {section === "notifications" && <NotificationsSection lang={lang} me={me} openMatch={openMatch} openLobbyInvite={openLobbyInvite} pushHint={!!me && !pushOn && pushSupport() === "ok" && typeof Notification !== "undefined" && Notification.permission !== "denied"} onEnablePush={enablePush} />}
                {section === "history" && <HistorySection lang={lang} me={me} openMatch={openMatch} />}
                {section === "admin" && isStaff && <AdminSection lang={lang} me={me} settings={settings} players={players} />}
                {section === "gsetup" && showGSetup && me && settings && <GoogleSetupWindow lang={lang} me={me} settings={settings} />}
                {section === "help" && <HelpSection lang={lang} me={me} settings={settings} />}
                {section === "recovery" && recoveryOk && <RecoverySection username={recoveryCfg!.username} />}
                {section === "about" && <AboutSection />}
                {section === "terms" && <TermsSection />}
                {section === "privacy" && <PrivacySection />}
                {section === "contact" && <ContactSection channelUrl={settings?.telegram_channel_url} />}
                </div>
              </div>
            )}
            </div>
          </>
        )}
      </main>

      {/* Floating rejoin: while the player has an active match, a pulsing
          circular button floats above the tab bar on every screen (this
          shell never renders inside the match room — the room replaces it),
          so leaving the room by accident is one tap to undo. */}
      {activeMine.length > 0 && (
        <button type="button" aria-label={L(lang, "ပွဲထဲဝင်မယ် — Match room သို့ ပြန်ဝင်မယ်", "Enter match — rejoin match room")}
          onClick={() => openMatch(activeMine[0]!.id)}
          className="neon-btn fixed bottom-24 right-4 z-30 flex h-14 items-center justify-center gap-1.5 rounded-full border border-[#e8c766] bg-gradient-to-br from-[#2563eb] to-[#7c3aed] px-4 shadow-[0_8px_24px_rgba(37,99,235,0.5)]">
          <span className="pointer-events-none absolute inset-0 animate-ping rounded-full bg-amber-300/30" aria-hidden="true" />
          <span className="relative text-[22px]">⚔️</span>
          <span className="relative text-[13px] font-extrabold text-white drop-shadow">{L(lang, "ပွဲထဲဝင်မယ်", "Enter match")}</span>
        </button>
      )}

      {/* Bottom nav */}
      <nav className="fixed inset-x-0 bottom-0 z-20 border-t-2 border-[#caa12f88] bg-[#0b1437]/97 pb-[env(safe-area-inset-bottom)] backdrop-blur" aria-label="Main">
        <div className="mx-auto grid max-w-3xl grid-cols-7">
          {navItems.map((n) => (
            <button key={n.id} type="button" onClick={() => go(n.id)}
              className={`neon-btn relative flex flex-col items-center gap-0.5 py-2 text-[10px] font-semibold ${tab === n.id ? "text-[#f3d27a] drop-shadow-[0_0_6px_rgba(233,199,103,0.65)]" : "text-slate-400"}`}
              aria-current={tab === n.id ? "page" : undefined}>
              <Icon d={n.icon} />
              {n.label}
              {n.badge ? <span className="absolute right-[18%] top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#fb4d6d] px-0.5 text-[9px] font-bold text-white">{n.badge}</span> : null}
              {tab === n.id && <span className="absolute inset-x-6 top-0 h-0.5 rounded bg-[#f3d27a] shadow-[0_0_8px_rgba(233,199,103,0.8)]" />}
            </button>
          ))}
        </div>
      </nav>

      {/* Background music: renders nothing at all unless the admin has
          enabled BGM and uploaded at least one track. */}
      {settings && <BgmPlayer lang={lang} settings={settings} />}
    </div>
    </DirectCtx.Provider>
    </SummaryCtx.Provider>
  );
}
