import React from "react";
import { AbsoluteFill, Html5Audio, Img, Sequence, interpolate, staticFile, useCurrentFrame } from "remotion";

const paper = "#F6F3E9";
const surface = "#FFFEFA";
const ink = "#182A23";
const green = "#174537";
const paleGreen = "#E1EBDF";
const muted = "#4F6259";
const line = "#C5CEC1";
const gold = "#F3D394";
const sans = '"PingFang SC", "Hiragino Sans GB", sans-serif';
const serif = '"Songti SC", "STSong", serif';
const figures = '"Avenir Next", "PingFang SC", sans-serif';
const cuts = { comparison: 138, carryover: 369, instructions: 546, end: 750 };

export const metroIntroConfig = { width: 1080, height: 1920, fps: 30, durationInFrames: cuts.end };

function Reveal({ children, at = 0, style }: {
  children: React.ReactNode;
  at?: number;
  style?: React.CSSProperties;
}) {
  const progress = interpolate(useCurrentFrame(), [at, at + 16], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: (value) => 1 - (1 - value) ** 3,
  });
  return <div style={{ ...style, opacity: progress, transform: `translateY(${(1 - progress) * 22}px)` }}>{children}</div>;
}

function Frame({ label, children, dark = false }: {
  label: string;
  children: React.ReactNode;
  dark?: boolean;
}) {
  return (
    <AbsoluteFill style={{ background: dark ? green : paper, color: dark ? surface : ink, fontFamily: sans, overflow: "hidden", padding: "140px 76px 0" }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: `2px solid ${dark ? "#6A8879" : line}`, paddingBottom: 25, fontSize: 30, fontWeight: 650 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
          <span style={{ width: 32, height: 8, borderRadius: 4, background: dark ? gold : "#983B2D" }} />
          上海地铁通勤
        </div>
        <span style={{ color: dark ? "#DCE7DC" : muted }}>{label}</span>
      </div>
      {children}
    </AbsoluteFill>
  );
}

function Heading({ children, dark = false, size = 100 }: { children: React.ReactNode; dark?: boolean; size?: number }) {
  return <div style={{ fontFamily: serif, fontWeight: 800, fontSize: size, lineHeight: 1.16, letterSpacing: -2, color: dark ? surface : green, marginTop: 75 }}>{children}</div>;
}

function Opening() {
  const { comparison } = cuts;
  const zoom = interpolate(useCurrentFrame(), [0, comparison], [1, 1.08]);
  return (
    <Frame label="12 月 1 日新票价">
      <Heading size={113}>上海地铁次卡<br />怎么买更省？</Heading>
      <Reveal at={9} style={{ marginTop: 31, fontSize: 41, color: muted }}>同样单程 6 元，坐几趟就会改变买法。</Reveal>
      <Reveal at={5} style={{ marginTop: 53, height: 630, overflow: "hidden", borderRadius: 26 }}>
        <Img src={staticFile("metro/train.png")} style={{ width: "100%", height: "100%", objectFit: "cover", objectPosition: "center 49%", transform: `scale(${zoom})` }} />
      </Reveal>
      <Reveal at={25} style={{ display: "flex", alignItems: "center", gap: 30, marginTop: 49, fontSize: 50, color: green, fontWeight: 650 }}>
        <span>30 趟</span><span style={{ height: 3, width: 65, background: line }} /><span>40 趟</span>
      </Reveal>
    </Frame>
  );
}

function Quote({ rides, way, price, comparison, at }: {
  rides: string;
  way: string;
  price: string;
  comparison: string;
  at: number;
}) {
  return (
    <Reveal at={at} style={{ border: `2px solid ${line}`, borderRadius: 23, background: surface, padding: "27px 34px 30px" }}>
      <div style={{ fontSize: 33, color: muted, fontWeight: 600 }}>{rides}</div>
      <div style={{ marginTop: 7, display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 16 }}>
        <span style={{ fontSize: 50, color: green, fontWeight: 700 }}>{way}</span>
        <span style={{ fontFamily: figures, fontSize: 88, lineHeight: 1.12, fontWeight: 750, color: green }}>{price}</span>
      </div>
      <div style={{ borderTop: `2px solid ${line}`, paddingTop: 17, marginTop: 16, fontSize: 36, color: muted }}>{comparison}</div>
    </Reveal>
  );
}

function Comparison() {
  return (
    <Frame label="同月购票比价">
      <Heading>30 趟和 40 趟<br />买法会变</Heading>
      <div style={{ fontSize: 36, color: muted, margin: "24px 0 39px", lineHeight: 1.55 }}>单程 ¥6，同一渠道当月从 ¥0 累计<br />手上没有次卡余次</div>
      <div style={{ display: "grid", gap: 24 }}>
        <Quote rides="同月 30 趟" way="刷卡 / 扫码" price="¥171" comparison="买 35 次票要 ¥190" at={3} />
        <Quote rides="同月 40 趟" way="买 45 次票" price="¥210" comparison="全程刷卡 / 扫码要 ¥225" at={34} />
      </div>
      <Reveal at={58} style={{ marginTop: 30, padding: "20px 24px", background: paleGreen, borderRadius: 12, fontSize: 33, lineHeight: 1.5, color: green }}>
        满 ¥90 后，从下一趟起享九折。
      </Reveal>
    </Frame>
  );
}

function Carryover() {
  return (
    <Frame label="跨月购票示例">
      <Heading>月底还有余次<br />下个月接着用</Heading>
      <div style={{ fontSize: 34, color: muted, marginTop: 28, lineHeight: 1.5 }}>2027 年 1–2 月，单程 ¥6，按工作日往返。</div>
      <Reveal at={4} style={{ display: "grid", gap: 30, marginTop: 56 }}>
        <div style={{ borderLeft: `8px solid ${green}`, background: surface, padding: "30px 34px", borderRadius: 16 }}>
          <div style={{ color: muted, fontSize: 34 }}>1 月 4 日</div>
          <div style={{ fontSize: 56, color: green, fontWeight: 700, marginTop: 12 }}>买 45 次票，月底余 3 次</div>
          <div style={{ fontSize: 35, marginTop: 14 }}>1 月坐 42 趟，购卡花 ¥210。</div>
        </div>
        <Reveal at={26}>
          <div style={{ borderLeft: `8px solid ${green}`, background: surface, padding: "30px 34px", borderRadius: 16 }}>
            <div style={{ color: muted, fontSize: 34 }}>2 月 1–2 日</div>
            <div style={{ fontSize: 56, color: green, fontWeight: 700, marginTop: 12 }}>先扣完剩下的 3 次</div>
            <div style={{ fontSize: 35, marginTop: 14 }}>本月其余 27 趟刷卡 / 扫码，共 ¥154.80。</div>
          </div>
        </Reveal>
      </Reveal>
      <div style={{ color: muted, fontSize: 34, marginTop: 32 }}>这张次卡有效至 2 月 3 日运营结束。</div>
      <Reveal at={49} style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginTop: 26, padding: "18px 25px", borderRadius: 14, background: paleGreen, color: green }}>
        <span style={{ fontSize: 38, fontWeight: 650 }}>两月预计合计</span>
        <span style={{ fontSize: 66, fontFamily: figures, fontWeight: 750 }}>¥364.80</span>
      </Reveal>
    </Frame>
  );
}

function Instructions() {
  return (
    <Frame label="试算自己的路线" dark>
      <Heading dark size={106}>先查单程票价<br />再算每月怎么买</Heading>
      <Reveal at={6} style={{ marginTop: 65, borderRadius: 22, background: surface, padding: "44px 40px", color: ink }}>
        <div style={{ display: "grid", gap: 40 }}>
          <div>
            <div style={{ color: green, fontSize: 50, fontWeight: 700 }}>点「查站间票价」</div>
            <div style={{ marginTop: 12, fontSize: 41, lineHeight: 1.45 }}>在上海地铁官方页面选出发站和到达站。</div>
          </div>
          <div style={{ borderTop: `2px solid ${line}`, paddingTop: 24 }}>
            <div style={{ color: green, fontSize: 50, fontWeight: 700 }}>回来填查到的单程票价</div>
            <div style={{ marginTop: 12, fontSize: 41, lineHeight: 1.45 }}>早晚可以分开填。在日历改行程，就能看每月哪天买、买哪档。</div>
          </div>
        </div>
      </Reveal>
      <Reveal at={35} style={{ marginTop: 68, color: gold, fontFamily: figures, fontWeight: 700, fontSize: 90 }}>
        metro.rth1.xyz
      </Reveal>
    </Frame>
  );
}

export const MetroIntro: React.FC = () => (
  <AbsoluteFill>
    <Sequence durationInFrames={cuts.comparison}><Opening /></Sequence>
    <Sequence from={cuts.comparison} durationInFrames={cuts.carryover - cuts.comparison}><Comparison /></Sequence>
    <Sequence from={cuts.carryover} durationInFrames={cuts.instructions - cuts.carryover}><Carryover /></Sequence>
    <Sequence from={cuts.instructions} durationInFrames={cuts.end - cuts.instructions}><Instructions /></Sequence>
  </AbsoluteFill>
);

export const MetroIntroSound: React.FC = () => (
  <AbsoluteFill>
    <MetroIntro />
    <Html5Audio src={staticFile("metro/narration.m4a")} />
    <Html5Audio src={staticFile("metro/music.m4a")} volume={0.34} />
    <Html5Audio src={staticFile("metro/train-ambience.m4a")} volume={0.62} />
  </AbsoluteFill>
);
