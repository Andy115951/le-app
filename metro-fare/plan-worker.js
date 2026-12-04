importScripts("fare.js", "plan.js");

self.onmessage = ({ data }) => {
  const { trips, settings } = data;
  self.postMessage(planCommute(trips, settings));
};
