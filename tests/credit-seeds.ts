import {env} from 'node:process'
import type {TestContext} from 'node:test'

export const seeds=[750,20261221,0xdecaf,0x51ced,0xb00c]
for(let i=0;i<Number(env.CREDIT_SEEDS);i++)seeds.push(i+1)

export function randomSource(seed:number){
  return ()=>{
    seed^=seed<<13
    seed^=seed>>>17
    seed^=seed<<5
    return seed>>>0
  }
}

// Keep arguments fixed and reinterpret them against the shorter document.
// Delete chunks first, then single operations until none can be dropped.
export async function runTrace<Step,Result>(t:TestContext,seed:number,steps:Step[],replay:(steps:Step[])=>Result|Promise<Result>){
  try {return await replay(steps)}
  catch(cause){
    for(let n=Math.ceil(steps.length/2);n;n=Math.floor(n/2)){
      for(let i=0;i<steps.length;){
        const trial=steps.toSpliced(i,n)
        try {await replay(trial);i+=n}
        catch {steps=trial}
      }
    }
    t.diagnostic('Seed '+seed+' · shrunk sequence '+JSON.stringify(steps))
    await replay(steps)
    throw cause
  }
}
