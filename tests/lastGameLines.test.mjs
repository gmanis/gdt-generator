import test from 'node:test';
import assert from 'node:assert/strict';
import { reconstructLastGameLines } from '../src/lastGameLines.ts';

function fixture(sevenD = false) {
  const player = (id, position) => ({playerId:id,position,name:{default:`Player ${id}`},toi:'10:00'});
  const forwards=Array.from({length:sevenD?11:12},(_,i)=>player(i+1,['L','C','R'][i%3]));
  const defense=Array.from({length:sevenD?7:6},(_,i)=>player(i+13,'D'));
  const box={id:123,gameState:'OFF',gameDate:'2026-12-05',startTimeUTC:'2026-12-06T00:00:00Z',awayTeam:{id:1,abbrev:'NYR'},homeTeam:{id:2,abbrev:'COL'},playerByGameStats:{awayTeam:{forwards,defense,goalies:[{playerId:20,name:{default:'Starting Goalie'},starter:true},{playerId:21,name:{default:'Backup Goalie'},starter:false}]},homeTeam:{goalies:[{playerId:90}]}}};
  const shifts=[];
  const time=s=>`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;
  const shift=(id,team,start,end)=>shifts.push({typeCode:517,period:1,startTime:time(start),endTime:time(end),playerId:id,teamId:team,firstName:'Player',lastName:String(id)});
  for(let line=0;line<4;line++) {
    const ids=forwards.slice(line*3,line*3+3).map(p=>p.playerId);
    if(ids.length===2) ids.push(19); // Seven-D alignment has a defenseman alongside two forwards; not a trio.
    const pair=line%3;
    for(const id of [...ids,13+pair*2,14+pair*2])shift(id,1,line*50,(line+1)*50);
  }
  shift(20,1,0,1000);
  shift(90,2,0,1000);
  for(const id of [91,92,93,94,95])shift(id,2,0,200);
  // A long power play must not dominate the inferred even-strength lines.
  for(const id of [1,5,9,13,15])shift(id,1,200,1000);
  for(const id of [91,92,93,94])shift(id,2,200,1000);
  return {box,shifts};
}

test('reconstructs distinct even-strength lines and pairs, excluding power plays',()=>{
 const {box,shifts}=fixture();
 const result=reconstructLastGameLines(box,shifts,'NYR');
 assert.deepEqual(result.forwards.map(line=>line.join(',')),['Player 1,Player 2,Player 3','Player 4,Player 5,Player 6','Player 7,Player 8,Player 9','Player 10,Player 11,Player 12']);
 assert.equal(new Set(result.forwards.flat()).size,12);
 assert.equal(new Set(result.defense.flat()).size,6);
 assert.deepEqual(result.goalies,['Player 20','Backup Goalie']);
 assert.equal(result.sourceKind,'last-game');
 assert.equal(result.lineupDate,'2026-12-05');
});

test('keeps the seventh defenseman and remaining two forwards',()=>{
 const {box,shifts}=fixture(true);
 const result=reconstructLastGameLines(box,shifts,'NYR');
 assert.equal(result.forwards.flat().filter(Boolean).length,11);
 assert.equal(result.extraDefense.length,1);
 assert.equal(result.extraDefense[0],'Player 19');
});

test('rejects unavailable shifts or incomplete games',()=>{
 const {box}=fixture();
 assert.throws(()=>reconstructLastGameLines(box,[],'NYR'),/Shift data/);
 assert.throws(()=>reconstructLastGameLines({...box,gameState:'LIVE'},[],'NYR'),/completed game/);
});
