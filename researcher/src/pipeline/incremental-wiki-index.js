"use strict";

const {createHash}=require("node:crypto");
const {safeSlug}=require("./wiki-generator");
// Atomic single-store FTS5 delta from a complete approved source snapshot.
// This is not a cross-store/repository checkpoint; graph/vector reconciliation
// must finish before the scheduler commits a repository-wide indexed ref.
function updateWikiIndex(db,slug,pages,{complete=false}={}){
 if(!safeSlug(slug)||complete!==true||!Array.isArray(pages))throw new Error("Complete source snapshot required");
 const seen=new Map();
 for(const page of pages){
  if(!page||typeof page.path!=="string"||!page.path.startsWith(slug+"/")||page.path.includes("\\")||
     page.path.split("/").some(part=>!part||part==="."||part==="..")||seen.has(page.path)||
     [page.title,page.category,page.content,page.teams].some(v=>typeof v!=="string"))throw new Error("Invalid snapshot page");
  const hash=createHash("sha256").update(JSON.stringify([page.title,page.category,page.content,page.teams])).digest("hex");
  seen.set(page.path,{page,hash});
 }
 db.exec("BEGIN IMMEDIATE");
 try{
  const existing=db.prepare("SELECT path,hash FROM wiki_page_hashes WHERE path LIKE ?").all(slug+"/%");
  const previous=new Map(existing.map(row=>[row.path,row.hash]));
  const indexed=new Map(db.prepare("SELECT path,count(*) AS c FROM wiki_search WHERE path LIKE ? GROUP BY path").all(slug+"/%").map(row=>[row.path,row.c]));
  const remove=db.prepare("DELETE FROM wiki_search WHERE path=?");
  const removeHash=db.prepare("DELETE FROM wiki_page_hashes WHERE path=?");
  const insert=db.prepare("INSERT INTO wiki_search(path,title,category,content,teams) VALUES(?,?,?,?,?)");
  const upsert=db.prepare("INSERT INTO wiki_page_hashes(path,hash) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET hash=excluded.hash");
  let inserted=0,updated=0,unchanged=0,removed=0;
  for(const [key,{page,hash}] of seen){
   if(previous.get(key)===hash&&indexed.get(key)===1){unchanged++;continue;}
   remove.run(key);insert.run(key,page.title,page.category,page.content,page.teams);upsert.run(key,hash);
   if(previous.has(key))updated++;else inserted++;
  }
  for(const key of new Set([...previous.keys(),...indexed.keys()]))if(!seen.has(key)){remove.run(key);removeHash.run(key);removed++;}
  db.exec("COMMIT");return {inserted,updated,unchanged,removed};
 }catch(error){db.exec("ROLLBACK");throw error;}
}
module.exports={updateWikiIndex};
