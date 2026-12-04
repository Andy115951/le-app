const { readFileSync } = require("node:fs");
const { prepareQdiiNavBasis } = require("../lib/qdii-nav-basis");

try {
  const [input, ...extra] = process.argv.slice(2);
  if (!input || extra.length) throw new Error("Usage: npm run --silent study:prepare-qdii-nav -- <local-nav-input.json>");
  let config;
  try {
    config = JSON.parse(readFileSync(input, "utf8"));
  } catch {
    throw new Error("Could not read a valid UTF-8 JSON input");
  }
  const { series, audit } = prepareQdiiNavBasis(config);
  console.error(JSON.stringify(audit));
  console.log(JSON.stringify(series));
} catch (error) {
  console.error("QDII NAV preparation failed:", error.message);
  process.exitCode = 1;
}
