'use strict';
const fs=require('fs'),path=require('path'),crypto=require('crypto'),assert=require('assert');
const root=path.resolve(__dirname,'../..');
function files(){const found=new Set();function visit(file){assert(file.startsWith(root+path.sep)&&!fs.lstatSync(file).isSymbolicLink());
  const relative=path.relative(root,file).split(path.sep).join('/');if(found.has(relative))return;found.add(relative);
  if(!file.endsWith('.js'))return;const text=fs.readFileSync(file,'utf8');
  for(const match of text.matchAll(/require\(['"](\.[^'"]+)['"]\)/g)){
    let dependency=path.resolve(path.dirname(file),match[1]);if(!/\.(js|json)$/.test(dependency))dependency+='.js';visit(dependency);
  }}visit(path.join(__dirname,'host-executor.js'));visit(path.join(__dirname,'application-builder.js'));return [...found].sort();}
function hashes(){return Object.fromEntries(files().map(file=>[file,crypto.createHash('sha256').update(fs.readFileSync(path.join(root,file))).digest('hex') ]));}
module.exports={files,hashes};
