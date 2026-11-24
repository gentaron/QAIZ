import { readFileSync } from "node:fs";
import { evaluate } from "../src/worldfield/research.ts";
import type { State } from "../src/worldfield/state.ts";
const files=process.argv.slice(2);
if(!files.length)throw new Error("Usage: node scripts/worldfield-evaluate.ts page1.json page2.json ...");
const states:State[]=files.flatMap(f=>{const v=JSON.parse(readFileSync(f,"utf8"));const rows=Array.isArray(v)?v:v.states;
  if(!Array.isArray(rows)||rows.some(s=>s?.schema!=="qaiz.worldfield/1"))throw new Error("Invalid state archive: "+f);
  return rows;});
console.log(JSON.stringify(evaluate(states),null,2));
