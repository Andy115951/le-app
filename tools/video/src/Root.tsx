import React from "react";
import { Composition } from "remotion";
import { DiaryIntro, diaryIntroConfig } from "./diary/Intro";
import { Intro as LedgerIntro, ledgerIntroConfig } from "./ledger/Intro";
import { MetroIntro, MetroIntroSound, metroIntroConfig } from "./metro/Intro";

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="LedgerIntro"
      component={LedgerIntro}
      {...ledgerIntroConfig}
    />
    <Composition id="DiaryIntro" component={DiaryIntro} {...diaryIntroConfig} />
    <Composition id="MetroIntro" component={MetroIntro} {...metroIntroConfig} />
    <Composition id="MetroIntroSound" component={MetroIntroSound} {...metroIntroConfig} />
  </>
);
