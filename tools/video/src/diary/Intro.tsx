import React from "react";
import {
  AbsoluteFill, Img, Sequence, interpolate,
  staticFile, useCurrentFrame
} from "remotion";

const paper = "#f7f7f0";
const surface = "#fffef9";
const ink = "#264e40";
const green = "#1c3b30";
const muted = "#596653";
const line = "#daddd0";
const gold = "#d1b277";
const serif = '"Songti SC", "Noto Serif CJK SC", "STSong", serif';
const sans = '"PingFang SC", "Noto Sans CJK SC", "Hiragino Sans GB", sans-serif';
const entry = "雨停了。窗台上的薄荷又长出了两片新叶。";
const revisedEntry = entry + "明天记得浇水。";
const cuts = { opening: 0, write: 108, sync: 306, history: 504, closing: 648, end: 750 };
export const diaryIntroConfig = {
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: cuts.end
};

function progress(frame: number, from: number, to: number) {
  return interpolate(frame, [from, to], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: (value) => 1 - (1 - value) ** 3
  });
}

function In({ children, at = 0, style }: {
  children: React.ReactNode;
  at?: number;
  style?: React.CSSProperties;
}) {
  const amount = progress(useCurrentFrame(), at, at + 22);
  return <div style={{ ...style, opacity: amount, transform: `translateY(${(1 - amount) * 27}px)` }}>{children}</div>;
}

function Icon({ size: width }: { size: number }) {
  return <Img src={staticFile("diary/icon.png")} style={{ display: "block", width, height: width, borderRadius: width * 0.22 }} />;
}

function Frame({ children, dark = false }: { children: React.ReactNode; dark?: boolean }) {
  return <AbsoluteFill style={{
    overflow: "hidden", fontFamily: sans, color: dark ? paper : ink,
    background: dark
      ? "radial-gradient(ellipse at 10% 92%, #41614c, #264e40 49%, #1c3b30 85%)"
      : "radial-gradient(ellipse at 90% 90%, #e7ecdf, #f7f7f0 65%)"
  }}>{children}</AbsoluteFill>;
}

function Folio({ label }: { label: string }) {
  return <div style={{
    position: "absolute", top: 102, left: 90, right: 90, display: "flex", alignItems: "center",
    justifyContent: "space-between", paddingBottom: 30, borderBottom: `2px solid ${line}`,
    fontSize: 30, fontWeight: 600
  }}>
    <div style={{ display: "flex", alignItems: "center", gap: 17 }}><Icon size={53} />留一句</div>
    <div style={{ color: muted, fontWeight: 500 }}>{label}</div>
  </div>;
}

function Headline({ children }: { children: React.ReactNode }) {
  return <In at={2} style={{ position: "absolute", top: 230, left: 90, right: 80 }}>
    <div style={{ fontFamily: serif, fontWeight: 800, fontSize: 92, lineHeight: 1.15, letterSpacing: -4 }}>{children}</div>
  </In>;
}

function Opening() {
  const frame = useCurrentFrame();
  const rotation = -8 + progress(frame, 12, 90) * 4;
  return <Frame dark>
    <div style={{ position: "absolute", inset: 48, border: "1px solid rgba(209, 178, 119, .32)", borderRadius: 3 }} />
    <div style={{ position: "absolute", left: -410, top: 700, width: 1520, height: 1520, borderRadius: "50%", border: "2px solid rgba(209, 178, 119, .18)" }} />
    <In style={{ position: "absolute", left: 94, top: 135, display: "flex", alignItems: "center", gap: 18 }}>
      <Icon size={65} /><span style={{ fontSize: 29, letterSpacing: 6, color: gold }}>离线日记</span>
    </In>
    <In at={5} style={{ position: "absolute", left: 91, top: 310 }}>
      <div style={{ fontFamily: serif, fontSize: 190, fontWeight: 800, letterSpacing: 6, lineHeight: 1.05 }}>留一句</div>
      <div style={{ fontSize: 47, marginTop: 40, color: "#e5e9d9" }}>今天，写一句就好。</div>
    </In>
    <In at={16} style={{ position: "absolute", left: 146, top: 865 }}>
      <div style={{
        position: "relative", boxSizing: "border-box", width: 790, height: 650, padding: "104px 87px 65px 121px",
        transform: `rotate(${rotation}deg)`, borderRadius: "6px 35px 35px 6px", background: surface, color: ink,
        boxShadow: "0 44px 100px #102b22aa", borderLeft: `18px solid ${gold}`
      }}>
        <div style={{ fontSize: 28, letterSpacing: 5, color: muted }}>今天</div>
        <div style={{ marginTop: 57, fontFamily: serif, fontWeight: 700, fontSize: 63, lineHeight: 1.54 }}>雨停了。<br />窗台上的薄荷又长出了两片新叶。</div>
        <div style={{ position: "absolute", left: 121, right: 87, bottom: 77, height: 2, background: line }} />
      </div>
    </In>
  </Frame>;
}

function Phone({ children, compact = false }: { children: React.ReactNode; compact?: boolean }) {
  return <div style={{
    position: "relative", width: compact ? 390 : 584, boxSizing: "border-box",
    height: compact ? 660 : 1030, background: paper, overflow: "hidden",
    border: `${compact ? 10 : 14}px solid ${green}`, borderRadius: compact ? 54 : 74,
    boxShadow: "0 38px 75px #213d2933, 0 4px 12px #213d2926"
  }}>
    <div style={{ position: "absolute", left: "50%", top: compact ? 17 : 20, translate: "-50% 0", width: compact ? 75 : 103, height: 9, borderRadius: 9, background: "#82917e" }} />
    {children}
  </div>;
}

function WriteScene() {
  const frame = useCurrentFrame();
  const characters = Array.from(entry);
  const visible = Math.floor(interpolate(frame, [32, 112], [0, characters.length], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp"
  }));
  const saved = progress(frame, 133, 155);
  return <Frame>
    <Folio label="离线保存" />
    <Headline>随手写。<br />停笔自动保存。</Headline>
    <In at={10} style={{ position: "absolute", top: 548, left: 248 }}>
      <Phone>
        <div style={{ padding: "86px 39px 36px" }}>
          <div style={{ fontWeight: 750, fontSize: 44 }}>随手记</div>
          <div style={{ marginTop: 31, color: muted, fontSize: 26 }}>今天</div>
          <div style={{
            marginTop: 20, background: surface, border: `2px solid ${line}`, borderRadius: 25,
            height: 335, padding: 27, boxSizing: "border-box", fontSize: 37, lineHeight: 1.62
          }}>
            {characters.slice(0, visible).join("")}
            <span style={{ display: "inline-block", verticalAlign: "-4px", marginLeft: 3, width: 3, height: 36, background: ink, opacity: (1 - saved) * (frame % 32 < 21 ? 1 : 0) }} />
          </div>
          <div style={{ color: muted, fontSize: 27, marginTop: 24 }}>
            {saved > 0.45 ? "✓  已保存到本机" : visible > 0 ? "等待保存…" : "\u00a0"}
          </div>
        </div>
        <div style={{
          position: "absolute", bottom: 0, left: 0, right: 0, display: "flex", justifyContent: "space-around",
          borderTop: `2px solid ${line}`, padding: "22px 9px 30px", background: "#eeefe5", fontSize: 25
        }}>
          {["随手记", "日记本", "回顾", "我的"].map((tab) => <span key={tab} style={{ fontWeight: tab === "随手记" ? 750 : 400 }}>{tab}</span>)}
        </div>
      </Phone>
    </In>
    <In at={136} style={{ position: "absolute", top: 1687, left: 0, right: 0, textAlign: "center", fontSize: 39, color: muted }}>离线也能写。</In>
  </Frame>;
}

function SyncScene() {
  const frame = useCurrentFrame();
  const travel = progress(frame, 55, 122);
  const arrived = progress(frame, 116, 147);
  return <Frame>
    <Folio label="局域网同步" />
    <Headline>想在电脑回看？<br />同一 Wi-Fi 同步。</Headline>
    <In at={10} style={{ position: "absolute", left: 89, top: 515 }}>
      <Phone compact>
        <div style={{ padding: "66px 26px 20px" }}>
          <div style={{ fontWeight: 750, fontSize: 37 }}>随手记</div>
          <div style={{ marginTop: 24, borderRadius: 21, border: `2px solid ${line}`, padding: 22, background: surface, fontSize: 29, lineHeight: 1.6 }}>{entry}</div>
          <div style={{ marginTop: 21, fontSize: 23, color: muted }}>已保存到本机</div>
        </div>
      </Phone>
    </In>
    <In at={27} style={{ position: "absolute", left: 542, top: 663, width: 450, color: muted, fontSize: 34, lineHeight: 1.65 }}>
      在电脑生成配对码，<br />用安卓扫码同步。
    </In>
    <In at={18} style={{ position: "absolute", left: 153, top: 1185, width: 838 }}>
      <div style={{
        boxSizing: "border-box", width: "100%", height: 453, border: `10px solid ${green}`,
        borderRadius: 29, overflow: "hidden", background: surface, boxShadow: "0 32px 64px #213d2933"
      }}>
        <div style={{ background: "#eeefe5", borderBottom: `2px solid ${line}`, padding: "16px 24px", display: "flex", alignItems: "center", gap: 9 }}>
          {["#8eaa91", "#aabca3", "#cbd8c3"].map((color) => <span key={color} style={{ width: 13, height: 13, background: color, borderRadius: "50%" }} />)}
          <span style={{ marginLeft: 12, color: muted, fontSize: 23 }}>留一句 · 电脑端</span>
        </div>
        <div style={{ padding: "32px 36px", display: "flex", flexDirection: "column", gap: 24 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <strong style={{ fontSize: 38 }}>日记本</strong>
            <span style={{ opacity: arrived, fontSize: 24, color: ink, background: "#e8efde", padding: "9px 15px", borderRadius: 20 }}>✓ 同步完成</span>
          </div>
          <div style={{
            opacity: arrived, translate: `0 ${(1 - arrived) * 18}px`, background: paper, padding: "23px 26px",
            border: `2px solid ${line}`, borderRadius: 15, fontSize: 31
          }}>{entry}</div>
        </div>
      </div>
      <div style={{
        margin: "0 auto", width: 910, height: 17, background: "#6e8575", borderRadius: "4px 4px 22px 22px",
        position: "relative", left: -36
      }} />
    </In>
    <div style={{
      position: "absolute", left: 477, top: 940, width: 164, height: 245, borderTop: "3px dashed #8c9c83",
      borderRight: "3px dashed #8c9c83", borderTopRightRadius: 52, boxSizing: "border-box",
      opacity: progress(frame, 34, 55) * (1 - progress(frame, 155, 190))
    }} />
    <div style={{
      position: "absolute", left: 476 + Math.min(1, travel * 2.3) * 153,
      top: 928 + Math.max(0, (travel - 0.37) / 0.63) * 255,
      opacity: progress(frame, 50, 67) * (1 - progress(frame, 113, 125)),
      width: 24, height: 24, border: `4px solid ${surface}`, borderRadius: "50%",
      background: "#aa8241", boxShadow: "0 0 0 5px #aa824129"
    }} />
    <In at={126} style={{ position: "absolute", top: 1734, left: 0, right: 0, textAlign: "center", fontSize: 38, color: muted }}>同一句话，电脑上接着读。</In>
  </Frame>;
}

function VersionCard({ label, body, current }: {
  label: string; body: string; current?: boolean;
}) {
  return <div style={{
    padding: "51px 51px 57px", border: `2px solid ${current ? "#acb9a5" : line}`, borderRadius: 33,
    background: current ? surface : "#f3f4eb", boxShadow: current ? "0 29px 64px #213d2925" : "none"
  }}>
    <div style={{ display: "flex", alignItems: "center", gap: 21, color: current ? ink : muted, fontSize: 32, fontWeight: 700 }}>
      <span style={{ width: 20, height: 20, borderRadius: "50%", background: current ? ink : "#99a593" }} />{label}
    </div>
    <div style={{ fontFamily: serif, fontSize: 47, lineHeight: 1.6, marginTop: 30 }}>{body}</div>
  </div>;
}

function HistoryScene() {
  return <Frame>
    <Folio label="版本历史" />
    <Headline>每次修改，<br />都有历史可查。</Headline>
    <In at={11} style={{ position: "absolute", top: 575, left: 90, right: 90 }}>
      <VersionCard label="所选历史版本" body={entry} />
    </In>
    <In at={35} style={{ position: "absolute", top: 969, left: 90, right: 90 }}>
      <VersionCard label="当前版本" body={revisedEntry} current />
    </In>
    <In at={59} style={{ position: "absolute", top: 1486, left: 90, right: 90, textAlign: "center", color: muted, fontSize: 37 }}>
      打开版本历史，对照改动前后的正文。
    </In>
  </Frame>;
}

function Closing() {
  return <Frame dark>
    <div style={{ position: "absolute", inset: 48, border: "1px solid rgba(209, 178, 119, .32)", borderRadius: 3 }} />
    <In at={0} style={{ position: "absolute", top: 546, left: 0, right: 0, display: "flex", flexDirection: "column", alignItems: "center" }}>
      <div style={{ border: "2px solid #d1b2778a", padding: 13, borderRadius: 55, boxShadow: "0 30px 80px #102b2280" }}><Icon size={170} /></div>
      <div style={{ marginTop: 60, fontFamily: serif, fontWeight: 800, fontSize: 146, letterSpacing: 9 }}>留一句</div>
    </In>
    <In at={18} style={{ position: "absolute", top: 1092, left: 0, right: 0, textAlign: "center" }}>
      <div style={{ color: "#e5e9d9", fontSize: 51 }}>把今天，留在自己手里。</div>
      <div style={{ height: 2, width: 70, background: gold, margin: "66px auto 39px" }} />
      <div style={{ color: gold, fontSize: 31, letterSpacing: 2 }}>离线日记 · 无需云端账号</div>
    </In>
  </Frame>;
}

export function DiaryIntro() {
  return <AbsoluteFill style={{ background: green }}>
    <Sequence from={cuts.opening} durationInFrames={cuts.write}><Opening /></Sequence>
    <Sequence from={cuts.write} durationInFrames={cuts.sync - cuts.write}><WriteScene /></Sequence>
    <Sequence from={cuts.sync} durationInFrames={cuts.history - cuts.sync}><SyncScene /></Sequence>
    <Sequence from={cuts.history} durationInFrames={cuts.closing - cuts.history}><HistoryScene /></Sequence>
    <Sequence from={cuts.closing} durationInFrames={cuts.end - cuts.closing}><Closing /></Sequence>
  </AbsoluteFill>;
}
