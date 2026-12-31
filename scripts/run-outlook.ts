/** Generate the frozen synthetic comparison. Explicit --live only. Run once per variant. */
import {createRequire} from "node:module";
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync} from "node:fs";

const [variant, live, keys] = process.argv.slice(2);
if (!["candidate","prior","baseline"].includes(variant) || live !== "--live" || !keys)
  throw Error("Expected candidate|prior|baseline --live <key file>");
const suite = process.argv.includes("--restore") ? "restore" : process.argv.includes("--atlas") ? "atlas" : process.argv.includes("--harbor") ? "harbor" : process.argv.includes("--compass") ? "compass" : process.argv.includes("--horizon") ? "horizon" : "outlook";
const test = ["atlas","harbor","compass"].includes(suite) && variant!=="baseline";
const restoreFlags = suite!=="restore" ? {} : Object.fromEntries(
  ["FAST_RANK","QUICK_PLAN","DECISIONS","EVIDENCE","FOCUS","DIRECT","ROUTING","SYNTHESIS","SCOPE","BALANCED"].map(
    flag=>["ORBIT_STRATEGY_"+flag,variant==="prior" || (variant==="candidate" && flag==="FAST_RANK") ? "on":"off"]));
const dir = "docs/ai-evals/"+suite+"/";
function batch(part:number, retry?:number) {
  const label = (retry ? "recovery-"+retry+"-" : "")+"blind-"+variant+"-"+part;
  const out = dir+label+".json";
  if (!existsSync(out)) {
    const result = spawnSync(process.execPath, [createRequire(process.argv[1]).resolve("tsx/cli"),
      "scripts/eval-ai.ts","--task","chat","--strategy-only","--network","large","--runs","1","--provider","openai",
      "--keys-from",keys,"--with-history","--with-withdrawal","--blind-suite","--"+suite,"--blind-part",String(part),
      "--label",label,"--out",out,...(retry ? ["--blind-cases",String(retry)] : [])],
      {stdio:"inherit",env:{...process.env,SMOKE_ALLOW_REMOTE:"0",ORBIT_PGLITE_DIR:"",
        ORBIT_STRATEGY_USERS:"eval-ai-user",ORBIT_STRATEGY:variant==="baseline"?"off":"on",
        ORBIT_STRATEGY_FAST_RANK:"on",ORBIT_STRATEGY_QUICK_PLAN:"on",ORBIT_STRATEGY_DECISIONS:"on",
        ORBIT_STRATEGY_EVIDENCE:"on",ORBIT_STRATEGY_BALANCED:suite==="atlas" && variant==="candidate"?"on":"off",
        ORBIT_STRATEGY_SCOPE:["atlas","harbor"].includes(suite) && variant==="candidate"?"on":"off",
        ORBIT_STRATEGY_SYNTHESIS:test && variant==="candidate"?"on":"off",
        ORBIT_STRATEGY_DIRECT:test?"on":"off",ORBIT_STRATEGY_FOCUS:test || variant==="candidate"?"on":"off",
        ORBIT_STRATEGY_ROUTING:test || suite==="horizon" && variant==="candidate"?"on":"off", ...restoreFlags}});
    if (result.status!==0) throw result.error ?? Error("Failed "+label);
  }
  if (!retry) {
    const chat = JSON.parse(readFileSync(out,"utf8")).tasks.chat;
    for (const id of chat.misses)
      if (!chat.strategyAnswers.some((a:{id:string})=>a.id===id)) batch(part,Number(id.split("-")[1]));
  }
}
const shard = process.argv.indexOf("--part");
if (shard < 0) {
  for (let part=1; part<=4; part++) batch(part);
} else {
  const part = Number(process.argv[shard+1]);
  if (!Number.isInteger(part) || part<1 || part>4) throw Error("Expected --part 1..4");
  batch(part);
}
