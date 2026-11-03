import React from "react";
import { Composition } from "remotion";
import { Intro, WIDTH, HEIGHT } from "./Intro";

export const RemotionRoot: React.FC = () => (
  <Composition
    id="Intro"
    component={Intro}
    durationInFrames={600}
    fps={30}
    width={WIDTH}
    height={HEIGHT}
  />
);
