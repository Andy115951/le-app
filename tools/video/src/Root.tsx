import React from "react";
import { Composition } from "remotion";
import { DiaryIntro, diaryIntroConfig } from "./diary/Intro";
import { Intro as LedgerIntro, ledgerIntroConfig } from "./ledger/Intro";

export const RemotionRoot: React.FC = () => (
  <>
    <Composition
      id="LedgerIntro"
      component={LedgerIntro}
      {...ledgerIntroConfig}
    />
    <Composition id="DiaryIntro" component={DiaryIntro} {...diaryIntroConfig} />
  </>
);
