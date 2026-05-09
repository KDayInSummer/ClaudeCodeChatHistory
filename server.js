#!/usr/bin/env node
const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const { execSync } = require('child_process');

const PORT = 8765;
const DEFAULT_PROJECT_PATH = process.argv[2] || __dirname;
const CLAUDE_DIR = path.join(process.env.HOME || process.env.USERPROFILE, '.claude', 'projects');

function encodeProjectPath(p) {
  return p.replace(/:/g, '-').replace(/\\/g, '-').replace(/\./g, '-').replace(/\//g, '-');
}

function parseJsonlFile(filePath) {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n').filter(Boolean);
  const messages = [];
  for (const line of lines) {
    try {
      const obj = JSON.parse(line);
      if (obj.type === 'user') {
        const blocks = [];
        if (typeof obj.message?.content === 'string') {
          if (obj.message.content) blocks.push({ type: 'text', text: obj.message.content });
        } else if (Array.isArray(obj.message?.content)) {
          for (const b of obj.message.content) {
            if (b.type === 'text' && b.text) blocks.push({ type: 'text', text: b.text });
            else if (b.type === 'tool_result') {
              const c = Array.isArray(b.content) ? b.content : (typeof b.content === 'string' ? [{ type: 'text', text: b.content }] : []);
              blocks.push({ type: 'tool_result', toolUseId: b.tool_use_id, text: c.filter(x => x.type === 'text').map(x => x.text).join('\n') });
            }
          }
        }
        if (blocks.length > 0) messages.push({ role: 'user', blocks, timestamp: obj.timestamp, uuid: obj.uuid });
      } else if (obj.type === 'assistant') {
        const blocks = [];
        const arr = obj.message?.content;
        if (!Array.isArray(arr)) continue;
        for (const b of arr) {
          if (b.type === 'thinking' && b.thinking) blocks.push({ type: 'thinking', text: b.thinking });
          else if (b.type === 'text' && b.text) blocks.push({ type: 'text', text: b.text });
          else if (b.type === 'tool_use') {
            let inputStr = '';
            try { inputStr = JSON.stringify(b.input, null, 2); } catch(e) { inputStr = String(b.input); }
            blocks.push({ type: 'tool_use', name: b.name, id: b.id, input: inputStr });
          }
        }
        if (blocks.length > 0) messages.push({ role: 'assistant', blocks, timestamp: obj.timestamp, uuid: obj.uuid });
      }
    } catch (e) {}
  }
  return messages;
}

function getConversations(dirPath) {
  const encoded = encodeProjectPath(dirPath);
  const projectsDir = path.join(CLAUDE_DIR, encoded);
  let files = [];
  try { files = fs.readdirSync(projectsDir).filter(f => f.endsWith('.jsonl')); } catch (e) {}
  const conversations = [];
  for (const file of files) {
    const messages = parseJsonlFile(path.join(projectsDir, file));
    if (messages.length > 0) {
      const firstUser = messages.find(m => m.role === 'user');
      const textBlock = firstUser?.blocks?.find(b => b.type === 'text');
      conversations.push({
        id: file.replace('.jsonl', ''), filename: file,
        firstTimestamp: messages[0].timestamp, lastTimestamp: messages[messages.length - 1].timestamp,
        messageCount: messages.length,
        preview: textBlock ? textBlock.text.substring(0, 60) : '(empty)',
        messages
      });
    }
  }
  conversations.sort((a, b) => new Date(b.firstTimestamp) - new Date(a.firstTimestamp));
  return conversations;
}

function buildPage() {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Claude Code 历史对话记录</title>
<style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f0f2f5; color: #333; }
  .sidebar { position: fixed; left: 0; top: 0; bottom: 0; width: 320px; background: #fff; border-right: 1px solid #e0e0e0; overflow-y: auto; z-index: 10; }
  .sidebar-header { padding: 16px 20px; border-bottom: 1px solid #e0e0e0; font-size: 18px; font-weight: 600; color: #1a1a1a; display: flex; align-items: center; justify-content: space-between; }
  .sidebar-header .title { flex: 1; }
  .refresh-btn { width: 32px; height: 32px; border-radius: 8px; border: 1px solid #e0e0e0; background: #fff; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 16px; transition: all 0.2s; color: #666; }
  .refresh-btn:hover { background: #f0f0f0; border-color: #ccc; }
  .refresh-btn.loading { animation: spin 0.8s linear infinite; }
  @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
  .refresh-btn.success { color: #34a853; border-color: #34a853; }
  .project-input-area { padding: 10px 20px; border-bottom: 1px solid #f0f0f0; display: flex; gap: 6px; }
  .project-input-area input { flex: 1; padding: 6px 10px; border: 1px solid #e0e0e0; border-radius: 6px; font-size: 12px; outline: none; font-family: 'Consolas','Monaco',monospace; }
  .project-input-area input:focus { border-color: #4285f4; }
  .project-input-area button { padding: 6px 12px; border-radius: 6px; border: 1px solid #4285f4; background: #4285f4; color: #fff; font-size: 12px; cursor: pointer; white-space: nowrap; }
  .project-input-area button:hover { background: #3367d6; }
  .status-bar { padding: 8px 20px; font-size: 11px; color: #888; border-bottom: 1px solid #f0f0f0; display: flex; align-items: center; gap: 6px; }
  .status-dot { width: 6px; height: 6px; border-radius: 50%; background: #34a853; }
  .conv-item { padding: 14px 20px; border-bottom: 1px solid #f0f0f0; cursor: pointer; transition: background 0.15s; }
  .conv-item:hover { background: #f5f5f5; }
  .conv-item.active { background: #e8f0fe; border-left: 3px solid #4285f4; }
  .conv-title { font-size: 14px; font-weight: 500; color: #1a1a1a; margin-bottom: 4px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .conv-meta { font-size: 12px; color: #888; }
  .conv-count { font-size: 12px; color: #4285f4; margin-top: 2px; }
  .main { margin-left: 320px; min-height: 100vh; }
  .chat-header { position: sticky; top: 0; background: #fff; border-bottom: 1px solid #e0e0e0; padding: 14px 24px; z-index: 5; }
  .chat-header h2 { font-size: 16px; font-weight: 600; }
  .chat-header .meta { font-size: 12px; color: #888; margin-top: 2px; }
  .chat-container { max-width: 900px; margin: 0 auto; padding: 20px 24px 60px; }
  .message { margin-bottom: 16px; display: flex; flex-direction: column; }
  .message.user { align-items: flex-end; }
  .message.assistant { align-items: flex-start; }
  .msg-label { font-size: 11px; color: #999; margin-bottom: 4px; padding: 0 4px; }
  .message.user .msg-label { text-align: right; }
  .msg-bubble { max-width: 85%; padding: 12px 16px; border-radius: 18px; font-size: 14px; line-height: 1.6; word-wrap: break-word; white-space: pre-wrap; }
  .message.user .msg-bubble { background: #0b93f6; color: #fff; border-bottom-right-radius: 4px; }
  .message.assistant .msg-bubble { background: #fff; color: #1a1a1a; border: 1px solid #e0e0e0; border-bottom-left-radius: 4px; box-shadow: 0 1px 2px rgba(0,0,0,0.04); }
  .msg-bubble code { background: rgba(0,0,0,0.06); padding: 1px 4px; border-radius: 3px; font-size: 13px; }
  .message.user .msg-bubble code { background: rgba(255,255,255,0.2); }
  .msg-bubble pre { background: #1e1e1e; color: #d4d4d4; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 13px; margin: 8px 0; white-space: pre; }
  .msg-bubble pre code { background: none; padding: 0; color: inherit; }
  .msg-time { font-size: 11px; color: #bbb; margin-top: 4px; padding: 0 4px; }
  .message.user .msg-time { text-align: right; }
  .thinking-block { max-width: 85%; margin-bottom: 6px; border-left: 3px solid #a0a0a0; padding: 8px 12px; background: #f8f8f8; border-radius: 0 8px 8px 0; font-size: 13px; color: #888; cursor: pointer; transition: all 0.2s; }
  .thinking-block .thinking-label { font-size: 11px; color: #aaa; margin-bottom: 4px; }
  .thinking-block .thinking-content { display: none; white-space: pre-wrap; line-height: 1.5; max-height: 400px; overflow-y: auto; }
  .thinking-block.expanded .thinking-content { display: block; }
  .thinking-block .toggle-hint { font-size: 11px; color: #bbb; }
  .tool-block { max-width: 85%; margin-bottom: 6px; border: 1px solid #e8e8e8; border-radius: 8px; overflow: hidden; font-size: 13px; }
  .tool-header { padding: 8px 12px; background: #f5f5f5; cursor: pointer; display: flex; align-items: center; gap: 8px; user-select: none; }
  .tool-header:hover { background: #eee; }
  .tool-badge { font-size: 10px; padding: 1px 6px; border-radius: 10px; font-weight: 500; }
  .tool-badge.bash { background: #e8f0fe; color: #1a73e8; }
  .tool-badge.write { background: #e6f4ea; color: #1e8e3e; }
  .tool-badge.edit { background: #fce8b2; color: #b06000; }
  .tool-badge.read { background: #f3e8fd; color: #8430ce; }
  .tool-badge.other { background: #f0f0f0; color: #666; }
  .tool-toggle { font-size: 10px; color: #aaa; margin-left: auto; }
  .tool-input { display: none; padding: 10px 12px; background: #fafafa; border-top: 1px solid #e8e8e8; white-space: pre-wrap; font-family: 'Consolas','Monaco',monospace; font-size: 12px; line-height: 1.5; max-height: 500px; overflow-y: auto; color: #333; }
  .tool-block.expanded .tool-input { display: block; }
  .tool-result-block { max-width: 85%; margin-bottom: 6px; border: 1px solid #e0e0e0; border-radius: 8px; overflow: hidden; font-size: 12px; }
  .tool-result-header { padding: 6px 12px; background: #f9f9f9; cursor: pointer; display: flex; align-items: center; gap: 6px; color: #888; user-select: none; }
  .tool-result-header:hover { background: #f0f0f0; }
  .tool-result-content { display: none; padding: 8px 12px; background: #fafafa; border-top: 1px solid #e0e0e0; white-space: pre-wrap; font-family: 'Consolas','Monaco',monospace; font-size: 11px; line-height: 1.4; max-height: 300px; overflow-y: auto; color: #555; }
  .tool-result-block.expanded .tool-result-content { display: block; }
  .welcome { text-align: center; padding: 100px 40px; color: #999; }
  .welcome h3 { font-size: 20px; margin-bottom: 8px; color: #666; }
  .welcome p { font-size: 14px; }
  .section-divider { text-align: center; margin: 24px 0 16px; position: relative; }
  .section-divider::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; border-top: 1px solid #e0e0e0; }
  .section-divider span { background: #f0f2f5; padding: 0 12px; position: relative; font-size: 12px; color: #999; }
  .expand-all-btn { font-size: 11px; padding: 4px 10px; border-radius: 6px; border: 1px solid #e0e0e0; background: #fff; cursor: pointer; color: #666; margin-left: 8px; }
  .expand-all-btn:hover { background: #f0f0f0; }
  @media (max-width: 768px) { .sidebar { width: 100%; position: relative; } .main { margin-left: 0; } }
</style>
</head>
<body>
<div class="sidebar">
  <div class="sidebar-header">
    <span class="title">历史对话</span>
    <button class="refresh-btn" id="refreshBtn" title="刷新">&#x21bb;</button>
  </div>
  <div class="status-bar">
    <span class="status-dot" id="statusDot"></span>
    <span id="statusText">已连接</span>
  </div>
  <div class="project-input-area">
    <input type="text" id="projectPath" value="${DEFAULT_PROJECT_PATH}" placeholder="输入项目路径，如 ${DEFAULT_PROJECT_PATH}">
    <button onclick="loadProject()">加载</button>
  </div>
  <div id="conv-list"></div>
</div>
<div class="main">
  <div class="chat-header" id="chat-header"></div>
  <div id="chat-content">
    <div class="welcome">
      <h3>Claude Code 历史对话查看器</h3>
      <p>请从左侧边栏选择一个对话，查看消息内容。</p>
    </div>
  </div>
</div>
<script>
let DATA = [];
let currentIdx = -1;

function formatTime(ts) { return new Date(ts).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}); }
function formatFullTime(ts) { return new Date(ts).toLocaleString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}); }
function escapeHtml(t) { return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;'); }
function renderMarkdown(t) { var h=escapeHtml(t); h=h.replace(/\\*\\*(.+?)\\*\\*/g,'<strong>$1</strong>'); return h; }
function getToolBadgeClass(n) { if(n==='Bash')return'bash'; if(n==='Write')return'write'; if(n==='Edit')return'edit'; if(n==='Read')return'read'; return'other'; }
var blockId=0; function nextId(){return 'b'+(blockId++);}

function renderBlocks(blocks) {
  var html='';
  for(var i=0;i<blocks.length;i++) {
    var b=blocks[i];
    if(b.type==='text') { html+='<div class="msg-bubble">'+renderMarkdown(b.text)+'</div>'; }
    else if(b.type==='thinking') {
      var id=nextId(), preview=b.text.substring(0,100).replace(/\\n/g,' ');
      html+='<div class="thinking-block" id="'+id+'">'
        +'<div class="thinking-label">思考过程 <span class="toggle-hint">&#9660;</span></div>'
        +'<div style="font-size:12px;color:#999;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">'+escapeHtml(preview)+'...</div>'
        +'<div class="thinking-content">'+escapeHtml(b.text)+'</div></div>';
    } else if(b.type==='tool_use') {
      var id=nextId(), badge=getToolBadgeClass(b.name);
      var short=b.input; if(short.length>200)short=short.substring(0,200)+'...';
      html+='<div class="tool-block" id="'+id+'">'
        +'<div class="tool-header">'
        +'<span class="tool-badge '+badge+'">'+escapeHtml(b.name)+'</span>'
        +'<span style="font-size:12px;color:#666;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:1;">'+escapeHtml(short)+'</span>'
        +'<span class="tool-toggle">&#9660;</span></div>'
        +'<div class="tool-input">'+escapeHtml(b.input)+'</div></div>';
    } else if(b.type==='tool_result') {
      var id=nextId(), preview=b.text.substring(0,120).replace(/\\n/g,' ');
      html+='<div class="tool-result-block" id="'+id+'">'
        +'<div class="tool-result-header">'
        +'<span style="font-size:10px;">&#x2193;</span> 工具结果'
        +'<span style="flex:1;"></span>'
        +'<span style="font-size:11px;color:#aaa;">'+escapeHtml(preview)+'...</span></div>'
        +'<div class="tool-result-content">'+escapeHtml(b.text)+'</div></div>';
    }
  }
  return html;
}

function renderSidebar() {
  var el=document.getElementById('conv-list'); el.innerHTML='';
  for(var i=0;i<DATA.length;i++) {
    (function(idx){
      var c=DATA[idx];
      var d=document.createElement('div'); d.className='conv-item'+(idx===currentIdx?' active':'');
      d.innerHTML='<div class="conv-title">'+escapeHtml(c.preview)+'</div>'
        +'<div class="conv-meta">'+formatTime(c.firstTimestamp)+' ~ '+formatTime(c.lastTimestamp)+'</div>'
        +'<div class="conv-count">'+c.messageCount+' 条消息</div>';
      d.onclick=function(){showConversation(idx);}; el.appendChild(d);
    })(i);
  }
}

function showConversation(idx) {
  currentIdx=idx; blockId=0; renderSidebar();
  var c=DATA[idx];
  document.getElementById('chat-header').innerHTML='<h2>'+escapeHtml(c.preview)+'</h2>'
    +'<div class="meta">'+c.messageCount+' 条消息 &middot; '+formatFullTime(c.firstTimestamp)+' ~ '+formatFullTime(c.lastTimestamp)+'</div>'
    +'<button class="expand-all-btn" onclick="toggleAll()">全部展开 / 全部折叠</button>';
  var html='', lastDate='';
  for(var i=0;i<c.messages.length;i++) {
    var m=c.messages[i];
    var d=new Date(m.timestamp), ds=d.toLocaleDateString('zh-CN');
    if(ds!==lastDate){lastDate=ds; html+='<div class="section-divider"><span>'+ds+'</span></div>';}
    var isToolOnly=m.role==='user'&&m.blocks.every(function(b){return b.type==='tool_result';});
    var dr=isToolOnly?'assistant':m.role;
    var rl=dr==='user'?'你':'模型';
    html+='<div class="message '+dr+'"><div class="msg-label">'+rl+'</div>'
      +renderBlocks(m.blocks)+'<div class="msg-time">'+formatFullTime(m.timestamp)+'</div></div>';
  }
  document.getElementById('chat-content').innerHTML='<div class="chat-container">'+html+'</div>';
  var chatEl=document.getElementById('chat-content');
  chatEl.onclick=function(e){
    var el=e.target;
    while(el&&el!==chatEl){
      if(el.classList.contains('thinking-block')||el.classList.contains('tool-block')||el.classList.contains('tool-result-block')){
        el.classList.toggle('expanded');return;
      }
      el=el.parentElement;
    }
  };
}

function toggleAll() { var els=document.querySelectorAll('.thinking-block,.tool-block,.tool-result-block'); for(var i=0;i<els.length;i++){els[i].classList.toggle('expanded');} }

function refresh() {
  var btn=document.getElementById('refreshBtn');
  var loadBtn=document.querySelector('.project-input-area button');
  btn.classList.add('loading'); btn.disabled=true;
  if(loadBtn){loadBtn.textContent='加载中...';loadBtn.disabled=true;}
  var p=document.getElementById('projectPath').value.trim();
  if(!p){if(loadBtn){loadBtn.textContent='加载';loadBtn.disabled=false;}btn.classList.remove('loading');btn.disabled=false;return;}
  fetch('/api/conversations?path='+encodeURIComponent(p))
    .then(function(r){return r.json();})
    .then(function(data){
      DATA=data;currentIdx=-1;renderSidebar();
      document.getElementById('chat-header').innerHTML='';
      document.getElementById('chat-content').innerHTML='<div class="welcome"><h3>Claude Code 历史对话查看器</h3><p>请从左侧边栏选择一个对话，查看消息内容。</p></div>';
    })
    .catch(function(e){alert('加载失败: '+e.message);})
    .then(function(){
      btn.classList.remove('loading'); btn.disabled=false;
      if(loadBtn){loadBtn.textContent='加载';loadBtn.disabled=false;}
      btn.classList.add('success'); setTimeout(function(){btn.classList.remove('success');},1000);
    });
}

function loadProject() { refresh(); }
document.getElementById('refreshBtn').onclick=refresh;
document.getElementById('projectPath').addEventListener('keydown',function(e){if(e.key==='Enter')loadProject();});
</script>
</body></html>`;
}

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);

  if (parsed.pathname === '/api/conversations') {
    const dirPath = parsed.query.path || DEFAULT_PROJECT_PATH;
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(getConversations(dirPath)));
    return;
  }

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(buildPage());
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('对话查看器已启动: http://localhost:' + PORT);
  console.log('按 Ctrl+C 停止。');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.log('端口 ' + PORT + ' 被占用，正在重启...');
    try {
      const result = execSync('netstat -ano | findstr :' + PORT + ' | findstr LISTENING', { encoding: 'utf-8' });
      const match = result.match(/\s+(\d+)\s*$/m);
      if (match) {
        execSync('taskkill /F /PID ' + match[1], { stdio: 'ignore' });
        console.log('已关闭旧进程 (PID: ' + match[1] + ')');
      }
    } catch (e2) {}
    setTimeout(() => {
      server.listen(PORT, '0.0.0.0');
    }, 1000);
  } else {
    console.error('服务器错误:', e.message);
  }
});
