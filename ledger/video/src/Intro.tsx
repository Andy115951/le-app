import React from "react";
import {
  AbsoluteFill,
  interpolate,
  Sequence,
  useCurrentFrame,
} from "remotion";
import { C, F, easeInOut, ramp } from "./theme";

/*
 * 简账 — 20s editorial intro.
 * All figures are synthetic. Nothing here reads the user's ledger.
 *
 * Timeline (30 fps, 600 frames):
 *   0–110    title
 *   100–270  three entries cascade in
 *   260–440  the month's surplus
 *   430–550  assets and net worth
 *   545–600  closing line
 */

const WIDTH = 1920;
const HEIGHT = 1080;

/** Fade + small upward drift. */
function Reveal({
  frame,
  start,
  end = start + 22,
  distance = 18,
  children,
  style,
}: {
  frame: number;
  start: number;
  end?: number;
  distance?: number;
  children: React.ReactNode;
  style?: React.CSSProperties;
}) {
  const p = ramp(frame, start, end);
  return (
    <div
      style={{
        opacity: p,
        transform: `translateY(${(1 - p) * distance}px)`,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

/** A hairline that draws itself from the left. */
function Rule({
  frame,
  start,
  end = start + 26,
  color = C.rule,
  thickness = 1,
  style,
}: {
  frame: number;
  start: number;
  end?: number;
  color?: string;
  thickness?: number;
  style?: React.CSSProperties;
}) {
  const p = ramp(frame, start, end, easeInOut);
  return (
    <div
      style={{
        height: thickness,
        background: color,
        width: `${p * 100}%`,
        ...style,
      }}
    />
  );
}

/** Counts from 0 to `to`, finishing at `end`. */
function Counter({
  frame,
  start,
  end,
  to,
  decimals = 0,
}: {
  frame: number;
  start: number;
  end: number;
  to: number;
  decimals?: number;
}) {
  const p = ramp(frame, start, end, easeInOut);
  const value = to * p;
  return (
    <span style={{ fontVariantNumeric: "tabular-nums" }}>
      {value.toLocaleString("en-US", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })}
    </span>
  );
}

function Title({ frame }: { frame: number }) {
  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
      }}
    >
      <Reveal frame={frame} start={4} end={34} distance={26}>
        <div
          style={{
            fontFamily: F.sans,
            fontSize: 15,
            letterSpacing: 8,
            color: C.muted,
            textTransform: "uppercase",
            marginBottom: 34,
          }}
        >
          LEDGER · 智账
        </div>
      </Reveal>

      <Reveal frame={frame} start={12} end={44} distance={22}>
        <div
          style={{
            fontFamily: F.serif,
            fontSize: 176,
            lineHeight: 1,
            color: C.ink,
            letterSpacing: 12,
            marginLeft: 12,
          }}
        >
          简账
        </div>
      </Reveal>

      <Reveal frame={frame} start={30} end={62} distance={14}>
        <div
          style={{
            marginTop: 44,
            fontFamily: F.serif,
            fontSize: 34,
            color: C.inkSoft,
            letterSpacing: 6,
            marginLeft: 6,
          }}
        >
          记一笔，就三秒
        </div>
      </Reveal>

      <Rule
        frame={frame}
        start={48}
        end={86}
        color={C.green}
        thickness={2}
        style={{ width: 72, marginTop: 52 }}
      />
    </AbsoluteFill>
  );
}

const ENTRIES = [
  { name: "午餐", detail: "银行卡 · 餐饮", amount: 38, at: 104 },
  { name: "房租", detail: "银行卡 · 居住", amount: 3000, at: 126 },
  { name: "交通", detail: "支付宝 · 出行", amount: 800, at: 148 },
];

function Entries({ frame }: { frame: number }) {
  return (
    <AbsoluteFill
      style={{ padding: "150px 260px", justifyContent: "center" }}
    >
      <Reveal frame={frame} start={96} end={120} distance={12}>
        <div
          style={{
            fontFamily: F.sans,
            fontSize: 15,
            letterSpacing: 6,
            color: C.muted,
            marginBottom: 8,
          }}
        >
          十月
        </div>
        <div
          style={{
            fontFamily: F.serif,
            fontSize: 46,
            color: C.ink,
            marginBottom: 18,
          }}
        >
          这个月记下的
        </div>
      </Reveal>

      {ENTRIES.map((e, i) => {
        const p = ramp(frame, e.at, e.at + 24, easeInOut);
        return (
          <div key={e.name}>
            <div
              style={{
                display: "flex",
                alignItems: "baseline",
                justifyContent: "space-between",
                padding: "34px 0",
                opacity: p,
                transform: `translateY(${(1 - p) * 16}px)`,
              }}
            >
              <div style={{ display: "flex", alignItems: "baseline", gap: 22 }}>
                <span
                  style={{
                    fontFamily: F.mono,
                    fontSize: 18,
                    color: C.greenSoft,
                    width: 28,
                  }}
                >
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span
                  style={{
                    fontFamily: F.serif,
                    fontSize: 44,
                    color: C.ink,
                    letterSpacing: 2,
                  }}
                >
                  {e.name}
                </span>
                <span
                  style={{ fontFamily: F.sans, fontSize: 20, color: C.muted }}
                >
                  {e.detail}
                </span>
              </div>
              <span
                style={{
                  fontFamily: F.mono,
                  fontSize: 52,
                  color: C.ink,
                  letterSpacing: -1,
                }}
              >
                −
                <Counter
                  frame={frame}
                  start={e.at}
                  end={e.at + 30}
                  to={e.amount}
                />
              </span>
            </div>
            {i < ENTRIES.length - 1 && (
              <Rule frame={frame} start={e.at + 12} end={e.at + 40} />
            )}
          </div>
        );
      })}
    </AbsoluteFill>
  );
}

function Surplus({ frame }: { frame: number }) {
  const rows = [
    { label: "期初余额", value: 120000, prefix: "", at: 268 },
    { label: "本月收入", value: 18000, prefix: "+", at: 292 },
    { label: "本月支出", value: 3838, prefix: "−", at: 316 },
  ];

  return (
    <AbsoluteFill
      style={{ padding: "150px 260px", justifyContent: "center" }}
    >
      <Reveal frame={frame} start={258} end={282} distance={12}>
        <div
          style={{
            fontFamily: F.serif,
            fontSize: 46,
            color: C.ink,
            marginBottom: 26,
          }}
        >
          这个月剩了多少
        </div>
      </Reveal>

      {rows.map((r) => (
        <div
          key={r.label}
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "baseline",
            padding: "22px 0",
            opacity: ramp(frame, r.at, r.at + 20),
          }}
        >
          <span style={{ fontFamily: F.sans, fontSize: 26, color: C.inkSoft }}>
            {r.label}
          </span>
          <span
            style={{ fontFamily: F.mono, fontSize: 44, color: C.inkSoft }}
          >
            {r.prefix}¥
            <Counter frame={frame} start={r.at} end={r.at + 34} to={r.value} />
          </span>
        </div>
      ))}

      <Rule frame={frame} start={338} end={368} color={C.ink} thickness={2} />

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          paddingTop: 36,
          opacity: ramp(frame, 352, 378),
        }}
      >
        <span
          style={{
            fontFamily: F.serif,
            fontSize: 40,
            color: C.ink,
            letterSpacing: 4,
          }}
        >
          本月结余
        </span>
        <span style={{ fontFamily: F.mono, fontSize: 96, color: C.green }}>
          ¥
          <Counter frame={frame} start={352} end={404} to={134162} />
        </span>
      </div>

      <div
        style={{
          marginTop: 24,
          fontFamily: F.sans,
          fontSize: 19,
          color: C.muted,
          letterSpacing: 1,
          opacity: ramp(frame, 386, 414),
        }}
      >
        结余不是余额。它不含期初资产，也不含投资市值的波动。
      </div>
    </AbsoluteFill>
  );
}

const ASSETS = [
  { name: "银行卡", value: 28462, at: 440 },
  { name: "支付宝理财", value: 106500, at: 456 },
  { name: "信用卡", value: -800, at: 472 },
];

function Assets({ frame }: { frame: number }) {
  return (
    <AbsoluteFill
      style={{ padding: "150px 260px", justifyContent: "center" }}
    >
      <Reveal frame={frame} start={432} end={456} distance={12}>
        <div
          style={{
            fontFamily: F.sans,
            fontSize: 15,
            letterSpacing: 6,
            color: C.muted,
            marginBottom: 10,
          }}
        >
          资产盘点
        </div>
        <div
          style={{
            fontFamily: F.serif,
            fontSize: 46,
            color: C.ink,
            marginBottom: 22,
          }}
        >
          现在总共有多少
        </div>
      </Reveal>

      {ASSETS.map((a) => (
        <div
          key={a.name}
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "baseline",
            padding: "24px 0",
            opacity: ramp(frame, a.at, a.at + 20),
          }}
        >
          <span style={{ fontFamily: F.serif, fontSize: 36, color: C.ink }}>
            {a.name}
          </span>
          <span
            style={{
              fontFamily: F.mono,
              fontSize: 44,
              color: a.value < 0 ? C.orange : C.inkSoft,
            }}
          >
            {a.value < 0 ? "−¥" : "¥"}
            <Counter
              frame={frame}
              start={a.at}
              end={a.at + 30}
              to={Math.abs(a.value)}
            />
          </span>
        </div>
      ))}

      <Rule frame={frame} start={492} end={518} color={C.ink} thickness={2} />

      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "baseline",
          paddingTop: 34,
          opacity: ramp(frame, 500, 526),
        }}
      >
        <span
          style={{
            fontFamily: F.serif,
            fontSize: 38,
            color: C.ink,
            letterSpacing: 4,
          }}
        >
          净资产
        </span>
        <span style={{ fontFamily: F.mono, fontSize: 88, color: C.green }}>
          ¥
          <Counter frame={frame} start={500} end={546} to={134162} />
        </span>
      </div>
    </AbsoluteFill>
  );
}

function Closing({ frame }: { frame: number }) {
  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        justifyContent: "center",
        flexDirection: "column",
      }}
    >
      <Reveal frame={frame} start={552} end={582} distance={18}>
        <div
          style={{
            fontFamily: F.serif,
            fontSize: 76,
            color: C.ink,
            letterSpacing: 10,
            marginLeft: 10,
          }}
        >
          只记你需要记的
        </div>
      </Reveal>
      <Rule
        frame={frame}
        start={572}
        end={596}
        color={C.green}
        thickness={2}
        style={{ width: 60, marginTop: 40 }}
      />
      <Reveal frame={frame} start={578} end={600} distance={10}>
        <div
          style={{
            marginTop: 30,
            fontFamily: F.sans,
            fontSize: 17,
            letterSpacing: 5,
            color: C.muted,
          }}
        >
          无广告 · 无账号 · 数据留在自己手里
        </div>
      </Reveal>
    </AbsoluteFill>
  );
}

export const Intro: React.FC = () => {
  const frame = useCurrentFrame();

  // A barely-there paper grain drift keeps the flat background alive.
  const drift = interpolate(frame, [0, 600], [0, -8]);

  return (
    <AbsoluteFill style={{ background: C.paper }}>
      <AbsoluteFill
        style={{
          background: `radial-gradient(ellipse at 50% ${48 + drift}%, ${C.paperDeep} 0%, ${C.paper} 58%)`,
          opacity: 0.9,
        }}
      />

      {/* Thin frame, like the edge of a printed page. */}
      <AbsoluteFill
        style={{
          margin: 44,
          border: `1px solid ${C.rule}`,
          opacity: 0.7,
        }}
      />

      <Sequence from={0} durationInFrames={112}>
        <Title frame={frame} />
      </Sequence>

      <Sequence from={96} durationInFrames={180}>
        <Entries frame={frame} />
      </Sequence>

      <Sequence from={258} durationInFrames={182}>
        <Surplus frame={frame} />
      </Sequence>

      <Sequence from={432} durationInFrames={118}>
        <Assets frame={frame} />
      </Sequence>

      <Sequence from={548} durationInFrames={52}>
        <Closing frame={frame} />
      </Sequence>

      {/* Page number, bottom right — a quiet printing detail. */}
      <div
        style={{
          position: "absolute",
          right: 96,
          bottom: 74,
          fontFamily: F.mono,
          fontSize: 14,
          letterSpacing: 2,
          color: C.muted,
          opacity: ramp(frame, 20, 50) * 0.8,
        }}
      >
        {String(Math.min(600, Math.floor(frame)) + 1).padStart(3, "0")}
        {" / 600"}
      </div>

      <div
        style={{
          position: "absolute",
          left: 96,
          bottom: 74,
          fontFamily: F.sans,
          fontSize: 14,
          letterSpacing: 3,
          color: C.muted,
          opacity: ramp(frame, 20, 50) * 0.8,
        }}
      >
        示例金额为虚构数据
      </div>
    </AbsoluteFill>
  );
};

export { WIDTH, HEIGHT };
