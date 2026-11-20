import React from "react";
import { AbsoluteFill, Img, Sequence, useCurrentFrame } from "remotion";
import { C, F, money, ramp } from "./theme";

const starts = { opening: 0, quick: 90, joy: 240, assets: 390, vault: 600, ai: 750, closing: 900, end: 990 };
export const ledgerIntroConfig = { width: 1920, height: 1080, fps: 30, durationInFrames: starts.end };

const brand = "#315e40";
const deep = "#1d3428";
const white = "#fffef9";
const moss = "#e4ebdc";
const gold = "#d7b975";
const logo = new URL("../../../../ledger/assets/icon.png", import.meta.url).href;
const cabinet = new URL("../../../../ledger/website/assets/safe-small.webp", import.meta.url).href;
const goldAtlas = new URL("../../../../ledger/website/assets/gold-atlas.webp", import.meta.url).href;
const goldRod = new URL("../../../../ledger/apps/client/assets/vault/gold-cylinder-natural.png", import.meta.url).href;

// This fictional example is shared by the quick entry, joy fund, and asset scenes.
const coffee = 28;
const joyLimit = 300;
const previousJoySpent = 100;
const checkpoint = { cash: 8500, investments: 4500, debt: 627 };
const checkpointNet = checkpoint.cash + checkpoint.investments - checkpoint.debt;
const estimatedNet = checkpointNet - coffee;
const yuan = (value: number) => `¥ ${money(Math.abs(value))}`;

const panel: React.CSSProperties = {
  width: 750, padding: "50px 55px", background: white, borderRadius: 34,
  border: "1px solid #dbe2d7", boxShadow: "0 37px 100px #263e2a1c", boxSizing: "border-box",
};
const amountStyle: React.CSSProperties = { fontFamily: F.mono, fontVariantNumeric: "tabular-nums", fontWeight: 600 };
const spread: React.CSSProperties = { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 20 };

function Reveal({ children, at = 0, style }: {
  children: React.ReactNode; at?: number; style?: React.CSSProperties;
}) {
  const p = ramp(useCurrentFrame(), at, at + 21);
  return <div style={{ ...style, opacity: p, transform: `translateY(${(1 - p) * 26}px)` }}>{children}</div>;
}

function Mark({ showNames = false, dark = false }: { showNames?: boolean; dark?: boolean }) {
  return (
    <div style={{ display: "flex", gap: 18, alignItems: "center", fontFamily: F.sans, fontSize: 28, fontWeight: 650 }}>
      <Img src={logo} style={{ width: 49, height: 49, borderRadius: 12 }} />
      {showNames ? "智账 / 简账" : "Ledger"}
      {dark && <span style={{ paddingLeft: 20, borderLeft: "1px solid #d7b97570", color: gold, fontSize: 23 }}>本地记账</span>}
    </div>
  );
}

function Frame({ children, dark = false }: { children: React.ReactNode; dark?: boolean }) {
  return (
    <AbsoluteFill style={{
      overflow: "hidden", color: dark ? C.paper : C.ink, fontFamily: F.sans,
      background: dark
        ? "radial-gradient(ellipse at 82% 48%, #43604b, #294334 54%, #1d3428 90%)"
        : "radial-gradient(ellipse at 87% 56%, #e5ebde, #f6f2e9 71%)",
    }}>
      <div style={{ position: "absolute", inset: 43, border: `1px solid ${dark ? "#d7b9754d" : "#d7d8ca"}`, borderRadius: 4 }} />
      {children}
    </AbsoluteFill>
  );
}

function Feature({ label, title, detail, children, dark = false }: {
  label: string; title: React.ReactNode; detail: React.ReactNode; children: React.ReactNode; dark?: boolean;
}) {
  return (
    <Frame dark={dark}>
      <div style={{ position: "absolute", top: 82, left: 122 }}><Mark dark={dark} /></div>
      <Reveal style={{ position: "absolute", left: 122, top: 287, width: 775 }}>
        <div style={{ color: dark ? gold : brand, fontSize: 32, fontWeight: 730, marginBottom: 30 }}>{label}</div>
        <div style={{ fontFamily: F.serif, fontSize: 86, fontWeight: 800, letterSpacing: -3, lineHeight: 1.22 }}>{title}</div>
        <div style={{ width: 48, height: 2, background: dark ? gold : brand, margin: "39px 0 30px" }} />
        <div style={{ fontSize: 31, lineHeight: 1.62, color: dark ? "#e1e8da" : "#4e5d4f" }}>{detail}</div>
      </Reveal>
      <Reveal at={7} style={{ position: "absolute", top: 152, right: 118, width: 820, height: 770, display: "grid", placeItems: "center" }}>
        {children}
      </Reveal>
      <div style={{ position: "absolute", bottom: 77, left: 122, fontSize: 23, color: dark ? "#e1e8da" : "#566452" }}>示例金额为虚构数据</div>
    </Frame>
  );
}

function LineItem({ label, value, muted = false }: { label: string; value: string; muted?: boolean }) {
  return (
    <div style={{ ...spread, minHeight: 69, fontSize: 30, color: muted ? "#536052" : C.ink }}>
      <span>{label}</span><span style={amountStyle}>{value}</span>
    </div>
  );
}

function Opening() {
  return (
    <Frame dark>
      <div style={{ position: "absolute", top: 92, left: 122 }}><Mark showNames dark /></div>
      <Reveal at={3} style={{ position: "absolute", top: 284, left: 122 }}>
        <div style={{ fontFamily: F.serif, fontSize: 111, lineHeight: 1.14, fontWeight: 800, letterSpacing: -4 }}>
          随手记收支，<br /><span style={{ color: "#e3c681" }}>按需盘资产。</span>
        </div>
        <div style={{ marginTop: 41, color: "#e1e8da", fontSize: 34 }}>一份留在自己设备里的账本。</div>
      </Reveal>
      <Reveal at={13} style={{ position: "absolute", top: 272, right: 133 }}>
        <div style={{ ...panel, width: 670, transform: "rotate(-3deg)", padding: "56px 56px 51px" }}>
          <div style={{ ...spread, marginBottom: 23, fontSize: 28, color: brand }}><strong>日常账本</strong><span>今日</span></div>
          <LineItem label="咖啡 · 支出" value={`−${yuan(coffee)}`} />
          <div style={{ borderTop: "1px solid #d6dfd2", marginTop: 20, paddingTop: 29 }}>
            <div style={{ fontSize: 28, color: "#536052" }}>估算净资产</div>
            <div style={{ ...amountStyle, color: brand, fontSize: 73, marginTop: 13 }}>{yuan(estimatedNet)}</div>
          </div>
        </div>
      </Reveal>
    </Frame>
  );
}

function QuickEntry() {
  const frame = useCurrentFrame();
  const typedAmount = String(coffee).slice(0, Math.max(0, Math.floor((frame - 22) / 8)));
  const marked = frame >= 66;
  const saved = frame >= 99;
  return (
    <Feature label="快速记" title={<>一杯咖啡，<br />填金额就能记。</>} detail={<>只填 {yuan(coffee)}，也可以保存这笔支出。<br />无需选账户，标签和备注选填。</>}>
      <div style={panel}>
        <div style={{ ...spread, color: brand, fontSize: 29 }}><strong>记一笔</strong><span>支出</span></div>
        <div style={{ ...amountStyle, fontSize: 99, color: typedAmount ? C.ink : "#536052", minHeight: 145, marginTop: 41 }}>
          {`¥ ${typedAmount || "0"}.00`}
        </div>
        <div style={{ display: "flex", gap: 18, fontSize: 26, marginBottom: 46 }}>
          <span style={{ padding: "13px 23px", borderRadius: 12, background: moss, color: brand }}>快速记</span>
          <span style={{ padding: "13px 23px", borderRadius: 12, background: marked ? "#eee4cb" : "#f1f2ec", color: marked ? "#66501e" : "#536052" }}>
            {marked ? "♥" : "♡"} 快乐金
          </span>
        </div>
        <div style={{ background: brand, color: white, textAlign: "center", borderRadius: 13, fontSize: 31, padding: "21px 0", fontWeight: 650 }}>
          {saved ? "✓ 已保存" : "保存"}
        </div>
      </div>
    </Feature>
  );
}

function JoyFund() {
  const frame = useCurrentFrame();
  const added = Math.round(coffee * ramp(frame, 40, 75));
  const spent = previousJoySpent + added;
  return (
    <Feature label="快乐金" title={<>给喜欢的事，<br />留一份月额度。</>} detail={<>把咖啡标为「快乐金」。<br />每月用了多少、还剩多少，一眼就能看见。</>}>
      <div style={panel}>
        <div style={{ ...spread, fontSize: 34, color: brand }}><strong>♥ 快乐金</strong><span style={{ fontSize: 26 }}>月额度 {yuan(joyLimit)}</span></div>
        <div style={{ fontSize: 29, marginTop: 51, color: "#536052" }}>本月剩余</div>
        <div style={{ ...amountStyle, fontSize: 101, color: brand, margin: "7px 0 26px" }}>{yuan(joyLimit - spent)}</div>
        <div style={{ borderRadius: 12, height: 17, background: moss, overflow: "hidden" }}>
          <div style={{ height: "100%", width: `${spent / joyLimit * 100}%`, background: "#6a865e" }} />
        </div>
        <LineItem label="本月已用" value={yuan(spent)} muted />
        <Reveal at={45} style={{ borderTop: "1px solid #dbe2d7", paddingTop: 13, marginTop: 15 }}>
          <LineItem label="刚记的咖啡" value={`+${yuan(coffee)}`} />
        </Reveal>
      </div>
    </Feature>
  );
}

function AssetCheckpoint() {
  const frame = useCurrentFrame();
  const showEstimate = frame >= 99;
  return (
    <Feature label="简易记账 · 资产盘点" title={<>填三个总额，<br />日常照常记。</>} detail={<>盘点填余额、市值和欠款，后续收支更新估算净资产。也可切换详细记账，逐个管理账户。</>}>
      <div style={panel}>
        <div style={{ ...spread, color: brand, fontSize: 29 }}>
          <strong>{showEstimate ? "资产总览" : "资产总额盘点"}</strong><span style={{ fontSize: 25 }}>简易记账</span>
        </div>
        <div style={{ marginTop: 32, minHeight: 255 }}>
          {showEstimate ? (
            <Reveal at={99}>
              <LineItem label="上次盘点净资产" value={yuan(checkpointNet)} />
              <LineItem label="盘点后净收支 · 咖啡" value={`−${yuan(coffee)}`} />
            </Reveal>
          ) : (
            <>
              <Reveal at={17}><LineItem label="现金及银行卡余额" value={yuan(checkpoint.cash)} /></Reveal>
              <Reveal at={30}><LineItem label="投资当前市值" value={yuan(checkpoint.investments)} /></Reveal>
              <Reveal at={43}><LineItem label="待偿金额" value={yuan(checkpoint.debt)} /></Reveal>
            </>
          )}
        </div>
        <div style={{ borderTop: "1px solid #dbe2d7", paddingTop: 24, minHeight: 116 }}>
          <Reveal at={showEstimate ? 108 : 59}>
            <div style={{ ...spread, alignItems: "baseline" }}>
              <strong style={{ fontSize: 30, color: brand }}>{showEstimate ? "估算净资产" : "盘点净资产"}</strong>
              <span style={{ ...amountStyle, fontSize: 60, color: brand }}>{yuan(showEstimate ? estimatedNet : checkpointNet)}</span>
            </div>
            <div style={{ fontSize: 23, color: "#536052", marginTop: 14 }}>
              {showEstimate ? "盘点净资产 + 盘点后净收支" : "余额 + 市值 − 欠款"}
            </div>
          </Reveal>
        </div>
      </div>
    </Feature>
  );
}

const goldPieces = [
  { x: 240, y: 344, size: 165, kind: "block" },
  { x: 399, y: 391, size: 106, kind: "rod" },
  { x: 386, y: 373, size: 105, kind: "rod" },
  { x: 173, y: 399, size: 66, kind: "coin" },
  { x: 192, y: 407, size: 65, kind: "coin" },
  { x: 163, y: 419, size: 67, kind: "coin" },
  { x: 492, y: 414, size: 40, kind: "grain" },
  { x: 505, y: 402, size: 36, kind: "grain" },
  { x: 519, y: 422, size: 36, kind: "grain" },
  { x: 531, y: 412, size: 35, kind: "grain" },
] as const;
const atlasPosition = { block: "0% 0%", coin: "0% 100%", grain: "100% 100%" } as const;

function Vault() {
  return (
    <Feature dark label="小金库" title={<>让积累，<br />看得见。</>} detail={<>估算净资产用金块、金币等形象展示。<br />打开小金库，就能看看自己攒了多少。</>}>
      <div style={{ position: "relative", width: 740, height: 700 }}>
        <Img src={cabinet} style={{ position: "absolute", top: -72, left: 0, width: 740, height: 740 }} />
        {goldPieces.map(({ x, y, size, kind }, i) => (
          <Reveal key={`${x}:${y}`} at={26 + i * 3} style={{ position: "absolute", left: x, top: y, width: size, height: size }}>
            {kind === "rod"
              ? <Img src={goldRod} style={{ width: size, marginTop: size * 0.31 }} />
              : <div style={{ width: size, height: size, backgroundImage: `url("${goldAtlas}")`, backgroundSize: "300% 200%", backgroundPosition: atlasPosition[kind] }} />}
          </Reveal>
        ))}
        <Reveal at={56} style={{ position: "absolute", left: 528, top: 441, width: 42, height: 18 }}>
          {[0, 7, 12, 22, 26, 32, 38].map((left, i) => (
            <span key={left} style={{ position: "absolute", left, top: (i * 7) % 16, width: 4 - i % 2, height: 4 - i % 2, borderRadius: "50%", background: "#edd291" }} />
          ))}
        </Reveal>
        <Reveal at={57} style={{ position: "absolute", bottom: 0, left: 0, right: 0, textAlign: "center" }}>
          <div style={{ ...amountStyle, fontSize: 62, color: "#f2d48c" }}>{yuan(estimatedNet)}</div>
          <div style={{ fontSize: 26, color: "#e1e8da", marginTop: 13 }}>1 块金块 · 2 根金条 · 3 枚金币 · 4 颗金粒 · 5 元金粉</div>
        </Reveal>
      </div>
    </Feature>
  );
}

const categories = [
  { label: "居住", amount: 1900 },
  { label: "餐饮", amount: 642 },
  { label: "交通", amount: 168 },
] as const;

function AiConnection() {
  const frame = useCurrentFrame();
  return (
    <Feature label="电脑端 · AI 连接（MCP）" title={<>这个月的钱，<br />花在哪儿？</>} detail={<>在电脑端手动开启只读连接，<br />让已连接的 AI 查询月报和支出分类。</>}>
      <div style={panel}>
        <div style={{ ...spread, color: brand, fontSize: 28 }}><strong>账本查询示例</strong><span>只读连接</span></div>
        <div style={{ background: moss, borderRadius: "17px 17px 3px 17px", margin: "37px 0 27px 108px", padding: "21px 28px", fontSize: 30 }}>这个月的钱主要花在哪儿？</div>
        {categories.map(({ label, amount }, i) => (
          <Reveal key={label} at={42 + i * 12} style={{ marginTop: 9 }}>
            <LineItem label={label} value={yuan(amount)} />
            <div style={{ background: "#e9ede5", borderRadius: 4, height: 6 }}>
              <div style={{ background: "#6a865e", borderRadius: 4, height: "100%", width: `${amount / categories[0].amount * ramp(frame, 47 + i * 12, 70 + i * 12) * 78}%` }} />
            </div>
          </Reveal>
        ))}
      </div>
    </Feature>
  );
}

function Closing() {
  return (
    <Frame dark>
      <Reveal style={{ position: "absolute", inset: 0, display: "grid", placeContent: "center", justifyItems: "center", textAlign: "center" }}>
        <Img src={logo} style={{ width: 124, height: 124, borderRadius: 30 }} />
        <div style={{ fontFamily: F.serif, fontSize: 91, fontWeight: 800, margin: "41px 0 0" }}>把生活记清楚。</div>
        <div style={{ fontSize: 32, color: gold, marginTop: 27 }}>智账（Android） · 简账（桌面）</div>
        <div style={{ fontSize: 29, color: "#e1e8da", marginTop: 34 }}>离线可记账 · 数据存本机 · 无广告</div>
      </Reveal>
    </Frame>
  );
}

export function Intro() {
  return (
    <AbsoluteFill style={{ background: deep }}>
      <Sequence from={starts.opening} durationInFrames={starts.quick - starts.opening}><Opening /></Sequence>
      <Sequence from={starts.quick} durationInFrames={starts.joy - starts.quick}><QuickEntry /></Sequence>
      <Sequence from={starts.joy} durationInFrames={starts.assets - starts.joy}><JoyFund /></Sequence>
      <Sequence from={starts.assets} durationInFrames={starts.vault - starts.assets}><AssetCheckpoint /></Sequence>
      <Sequence from={starts.vault} durationInFrames={starts.ai - starts.vault}><Vault /></Sequence>
      <Sequence from={starts.ai} durationInFrames={starts.closing - starts.ai}><AiConnection /></Sequence>
      <Sequence from={starts.closing} durationInFrames={starts.end - starts.closing}><Closing /></Sequence>
    </AbsoluteFill>
  );
}
