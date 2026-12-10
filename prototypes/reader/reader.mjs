// Compare a conversation beside the PDF, below it, and over a single reading surface.
import { getDocument, GlobalWorkerOptions, TextLayer } from '/pdf.mjs'
GlobalWorkerOptions.workerSrc='/pdf.worker.mjs'
const $=id=>document.getElementById(id)
const names={A:'侧栏对话',B:'底部对话',C:'浮窗精读',D:'按需翻译'}
const langs={en:'英文原文',zh:'中文译文'}
const narrow=matchMedia('(max-width:760px)')
const officialExtension=new URLSearchParams(location.search).get('provider')==='immersive'
let variant=officialExtension?'D':new URLSearchParams(location.search).get('variant') || 'A'
if (!(Object.hasOwn(names,variant))) variant='A'
let number=1, mode=variant==='D'?'flow':(narrow.matches||variant==='C'?'zh':'both'), generation=0
let selected=null, draft=null, noticeTimer
const docs={}
const sizes=new ResizeObserver(entries=>{
  for(const entry of entries){
    const layer=entry.target.querySelector('.textLayer')
    if(layer) layer.style.transform='scale('+entry.contentRect.width/480+')'
  }
})
function notice(message){
  clearTimeout(noticeTimer)
  $('status').textContent=message
  noticeTimer=setTimeout(()=>$('status').textContent='',2800)
}
function openChat(open){
  document.body.classList.toggle('nochat',!open)
  $('chatToggle').setAttribute('aria-expanded',String(open))
}
$('chatToggle').onclick=()=>openChat(document.body.classList.contains('nochat'))
$('close').onclick=()=>{openChat(false);$('chatToggle').focus()}
function setVariant(key){
  variant=key
  document.body.dataset.v=key
  $('variantName').textContent='方案 '+key+' · '+names[key]
  const url=new URL(location.href)
  url.searchParams.set('variant',key)
  history.replaceState(null,'',url)
  openChat(!narrow.matches && key!=='C' && key!=='D')
}
function cycle(step){
  if(officialExtension)return
  const keys=Object.keys(names)
  const next=keys[(keys.indexOf(variant)+step+keys.length)%keys.length]
  setVariant(next)
  mode=next==='D'?'flow':(narrow.matches||next==='C'?'zh':'both')
  paint()
}
$('forward').onclick=()=>cycle(1)
$('back').onclick=()=>cycle(-1)
document.addEventListener('keydown',e=>{
  if(e.target.closest('input,textarea,[contenteditable]') || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey) return
  if(e.key==='Escape') hideTools()
  if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();cycle(e.key==='ArrowLeft'?-1:1)}
})
function hideTools(){
  if($('tools').hidePopover) $('tools').hidePopover()
  else $('tools').hidden=true
}
if (!Object.hasOwn(HTMLElement.prototype,'popover')) {
  $('tools').hidden=true
  document.addEventListener('pointerdown',e=>{if(!e.target.closest('#tools'))hideTools()})
}
async function draw(){
  const sequence=++generation
  hideTools()
  selected=null
  sizes.disconnect()
  $('papers').replaceChildren()
  $('papers').classList.toggle('single',mode!=='both')
  $('count').textContent=number+' / 2'
  $('prev').disabled=number===1
  $('next').disabled=number===2
  document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.mode===mode))
  if(mode==='flow'){drawParagraphs();return}
  const active=mode==='both'?['en','zh']:[mode]
  await Promise.all(active.map(async lang=>{
    const pane=document.createElement('section')
    pane.className='pane'
    pane.innerHTML='<h2></h2><div class="sheet"><canvas></canvas><div class="textLayer"></div></div>'
    pane.firstChild.textContent=langs[lang]+'　/　'+lang.toUpperCase()
    const sheet=pane.querySelector('.sheet')
    sheet.dataset.lang=lang
    $('papers').append(pane)
    const page=await docs[lang].getPage(number)
    if(sequence!==generation)return
    const viewport=page.getViewport({scale:480/page.getViewport({scale:1}).width})
    const surface=page.getViewport({scale:viewport.scale*2})
    const canvas=sheet.querySelector('canvas')
    canvas.width=surface.width
    canvas.height=surface.height
    canvas.setAttribute('aria-label',langs[lang]+'第 '+number+' 页')
    const layer=sheet.querySelector('.textLayer')
    layer.lang=lang
    layer.style.setProperty('--total-scale-factor',viewport.scale)
    const text=new TextLayer({container:layer,viewport,textContentSource:page.streamTextContent()})
    await Promise.all([page.render({canvas,viewport:surface}).promise,text.render()])
    if(sequence!==generation)return
    Object.assign(layer.style,{width:'480px',height:viewport.height+'px',transform:'scale('+sheet.clientWidth/480+')'})
    sizes.observe(sheet)
  }))
}
function paint(){return draw()}
document.querySelectorAll('[data-mode]').forEach(b=>b.onclick=()=>{mode=b.dataset.mode;paint()})
$('prev').onclick=()=>{number--;paint();$('scroll').scrollTop=0}
$('next').onclick=()=>{number++;paint();$('scroll').scrollTop=0}
function sheetFor(lang){return document.querySelector('.sheet[data-lang="'+lang+'"]')}
function snapshot(range,sheet){
  const box=sheet.getBoundingClientRect()
  const rects=Array.from(range.getClientRects()).filter(r=>r.width>0 && r.height>0).map(r=>[(r.left-box.left)/box.width,(r.top-box.top)/box.height,r.width/box.width,r.height/box.height])
  return {lang:sheet.dataset.lang,page:number,text:range.toString().trim(),rects}
}
function readSelection(){
  if(officialExtension)return
  const sel=getSelection()
  if(!sel.rangeCount || sel.isCollapsed)return
  const range=sel.getRangeAt(0)
  const container=range.commonAncestorContainer
  const element=container.nodeType===1?container:container.parentElement
  const passage=element?.closest('.passage')
  const sheet=element?.closest('.sheet')
  if(passage && range.toString().trim()){
    const text=range.toString().trim()
    const lang=passage.lang
    showSelectionTools(range,{text,lang,page:number},true)
    return
  }
  if(!sheet || !range.toString().trim())return
  showSelectionTools(range,snapshot(range,sheet),false)
}
function showSelectionTools(range,quote,flow){
  selected=quote
  $('meaning').hidden=true
  $('lookup').hidden=quote.lang==='zh' ? normalizeTerm(quote.text).length>12 : quote.text.trim().split(/\s+/).length>6
  $('translateParagraph').hidden=true
  if(!flow){
    const index=quote.lang==='en'?0:1
    const line=range.startContainer.parentElement?.closest('.textLayer span')?.textContent || ''
    const candidates=samplePages[quote.page-1].paragraphs.filter(pair=>normalizeTerm(pair[index]).includes(normalizeTerm(quote.text)))
    const matches=candidates.length===1?candidates:candidates.filter(pair=>line.trim() && normalizeTerm(pair[index]).includes(normalizeTerm(line)))
    if(matches.length===1){
      $('translateParagraph').hidden=false
      $('translateParagraph').textContent=index?'本段原文':'译本段'
      $('translateParagraph').onclick=()=>showGloss('第 '+quote.page+' 页 · 本段'+(index?'原文':'译文'),'',matches[0][1-index])
    }
  }
  for(const id of ['ask','explain','same'])$(id).hidden=flow
  if(flow && $('lookup').hidden && quote.lang==='en') {
    $('lookup').hidden=false
    $('lookup').textContent='查看选段译文'
  } else $('lookup').textContent='查词'

  const pos=range.getBoundingClientRect()
  Object.assign($('anchor').style,{left:Math.max(0,pos.left)+'px',top:Math.max(0,pos.top)+'px',width:pos.width+'px',height:pos.height+'px'})
  $('same').textContent=selected.lang==='zh'?'同页原文':'同页译文'
  if($('tools').showPopover)$('tools').showPopover()
  else {$('tools').hidden=false;Object.assign($('tools').style,{position:'fixed',inset:'auto 8px 60px',zIndex:5})}
}
$('papers').addEventListener('pointerup',()=>requestAnimationFrame(readSelection))
document.addEventListener('keyup',e=>{if(e.shiftKey) readSelection()})
$('scroll').onscroll=hideTools
function label(q){return '第 '+q.page+' 页 · '+langs[q.lang]}
function cite(container,q,caption){
  const b=document.createElement('button')
  b.type='button';b.className='citation';b.textContent=caption || label(q)+'　↗'
  b.title=q.text;b.onclick=()=>locate(q);container.append(b)
}
async function locate(q){
  number=q.page
  if(mode!=='both')mode=q.lang
  if(narrow.matches || variant==='C') openChat(false)
  await paint()
  const sheet=sheetFor(q.lang)
  let rects=q.rects
  if(q.evidence){
    const line=Array.from(sheet.querySelectorAll('.textLayer span')).find(el=>el.textContent.startsWith(q.evidence))
    if(line){
      const range=document.createRange()
      range.selectNodeContents(line)
      rects=snapshot(range,sheet).rects
    }
  }
  for(const [x,y,w,h] of rects){
    const mark=document.createElement('span');mark.className='mark'
    Object.assign(mark.style,{left:x*100+'%',top:y*100+'%',width:w*100+'%',height:h*100+'%'})
    sheet.append(mark)
  }
  const target=sheet.querySelector('.mark') || sheet
  target.scrollIntoView({block:'center'})
  notice('已定位 · '+label(q))
}
function attach(q){
  draft=q
  $('draft').replaceChildren()
  cite($('draft'),q,label(q)+'　“'+q.text.slice(0,42)+'”')
  openChat(true);hideTools();$('question').focus()
}
$('ask').onclick=()=>{if(selected)attach(selected)}
$('same').onclick=async()=>{
  const other=selected.lang==='zh'?'en':'zh'
  mode=other;await paint();$('scroll').scrollTop=0;notice('第 '+number+' 页 · '+langs[other])
}
$('copy').onclick=async()=>{
  const q=selected
  if(!q)return
  try{await navigator.clipboard.writeText(q.text+'\n——《日落后的森林》 · '+label(q));notice('已复制选段、文档名和页码')}
  catch{notice('请允许浏览器访问剪贴板后重试')}
  hideTools()
}
function add(tag,parent,value){
  const el=document.createElement(tag);el.textContent=value;parent.append(el);return el
}
function answer(q,question){
  const entry=add('div',$('history'),'');entry.className='entry'
  $('intro').hidden=true
  add('strong',entry,question)
  cite(entry,q,label(q)+'　“'+q.text.slice(0,46)+'” ↗')
  const method=/怎么|计算|样地|采样|方法|多少|how|method/i.test(question)
  const evening=/全天|白天|时段|局限|daytime/i.test(question)
  const explain=question==='解释这段'
  const page=method||evening?2:q.page
  let reply
  if(method) reply='对六对样地分别计算「开阔地傍晚均温 − 林内傍晚均温」，再取平均，得到 3 °C。采样覆盖七个傍晚，每天 18:00–20:00。'
  else if(evening)reply='观测只覆盖傍晚的两个小时。要判断全天是否更凉，还需要白天的配对数据。'
  else if(explain)reply=q.page===1?'这一页比较的是同一傍晚时段的气温，林内比开阔地平均低 3 °C。':'这一页交代了比较条件。每对样地在相同时段采样，再比较两处的平均气温。'
  else reply='本地原型已收到你选的文字。可以试问「温差是怎么算的？」或「这个结果适用于白天吗？」。'
  add('p',entry,reply)
  if(method||evening||explain)cite(entry,{page,lang:'en',text:'示例研究的原文依据',evidence:method?'For each pair':evening?'No daytime':page===1?'Across the paired':'Six pairs',rects:[]},'核对原文依据 · 第 '+page+' 页 ↗')
  draft=q;$('draft').replaceChildren();cite($('draft'),q,'继续追问 · '+label(q))
  $('question').value='';entry.scrollIntoView({block:'nearest'})
}
$('explain').onclick=()=>{if(selected){attach(selected);answer(draft,'解释这段')}}
$('form').onsubmit=e=>{
  e.preventDefault()
  if(!draft){notice('请先划选文字，或试用示例问题');return}
  const question=$('question').value.trim()
  if(question)answer(draft,question)
  else $('question').focus()
}
$('demo').onclick=async()=>{
  number=1
  if(mode==='en'||mode==='flow')mode='zh'
  await paint()
  const sheet=sheetFor('zh')
  const span=Array.from(sheet.querySelectorAll('.textLayer span')).find(s=>s.textContent.includes('温差'))
  if(!span){notice('请在正文中选择一句文字');return}
  const range=document.createRange();range.selectNodeContents(span)
  const end=Array.from(sheet.querySelectorAll('.textLayer span')).find(el=>el.textContent.startsWith('。该结果'))
  if(end?.firstChild)range.setEnd(end.firstChild,1)
  attach(snapshot(range,sheet));$('question').value='温差是怎么算的？'
}
// Bilingual passages are editorially aligned for this two-page fixture.
const samplePages=[
  {title:'Forests after dusk',section:'Observations',paragraphs:[
    ['Forest interiors remained cooler than nearby open sites during the evening observation window.','在傍晚的观测时段，林内气温低于邻近开阔地。'],
    ['Across the paired sites, the mean difference was 3 °C. The comparison describes the sampled hours and does not establish an all-day cooling effect.','在配对样地中，两处的平均温差为 3 °C。该结果描述的是采样时段内的差异，全天的降温效果仍需更多观测。']
  ]},
  {title:'Field methods',section:'Paired sampling',paragraphs:[
    ['Six pairs of forest and open sites were sampled from 18:00 to 20:00 for seven evenings. Sensors recorded air temperature at a height of 1.5 m.','研究选取六对林内与开阔地样地，连续七天在 18:00 至 20:00 采样。传感器在距地面 1.5 米处记录气温。'],
    ['For each pair, the evening mean at the forest site was subtracted from the evening mean at the open site. The six differences were then averaged.','对每对样地，先用开阔地傍晚均温减去林内傍晚均温，再对六个温差取平均值。']
  ]}
]
const terms=new Map(Object.entries({
  mean:'平均值。这里指气温或温差的算术平均值。','mean difference':'平均差值，本文具体指配对样地之间的平均温差。',
  paired:'配对的。每个林内样地都有一个相对应的开阔地样地。','paired sites':'配对样地，用来比较两种环境中的观测结果。',
  sites:'样地，即采集气温数据的地点。',site:'样地，采集观测数据的地点。',window:'时段，这里指进行观测的时间范围。','observation window':'观测时段。',
  interiors:'内部。forest interiors 在本文指森林内部。','forest interiors':'森林内部，文中简称林内。',
  'open sites':'开阔地样地。',cooler:'温度较低的。',sampled:'已采样的，或进行了采样，取决于句中位置。',
  difference:'差值。这里比较两处的气温。',differences:'差值，这里指每对样地的温差。',averaged:'取了平均值。',
  subtracted:'减去。这里用开阔地的均温减去林内均温。',height:'高度，这里指传感器与地面的距离。',sensors:'传感器。'
}))
const originalTerms=new Map(Object.entries({
  '样地':'site','配对样地':'paired sites','观测时段':'observation window','林内':'forest interior','开阔地':'open site',
  '平均温差':'mean difference','气温':'air temperature','传感器':'sensors','均温':'mean temperature','平均值':'mean','温差':'temperature difference'
}))
function normalizeTerm(text){
  return text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,' ').replace(/(?<=\p{Script=Han}) (?=\p{Script=Han})/gu,'')
}
function showGloss(label,word,result){
  $('meaning').replaceChildren()
  add('small',$('meaning'),label)
  if(word)add('strong',$('meaning'),word)
  add('p',$('meaning'),result)
  $('meaning').hidden=false
}
$('lookup').onclick=()=>{
  if(!selected)return
  const key=normalizeTerm(selected.text).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu,'')
  const index=selected.lang==='en'?0:1
  const match=samplePages[selected.page-1].paragraphs.find(pair=>normalizeTerm(pair[index])===normalizeTerm(selected.text))
  const definition=(index?originalTerms:terms).get(key)
  const result=definition || match?.[1-index] || '示例词库暂未收录此选文。可在逐段视图点「译本段」查看上下文。'
  showGloss('本地示例 · 第 '+selected.page+' 页',selected.text,result)
}
const expanded=new Set()
function drawParagraphs(){
  const page=samplePages[number-1]
  const article=add('article',$('papers'),'')
  article.className='flowPaper'
  add('small',article,'FIELD NOTES　/　示例正文节选 · 第 '+number+' 页')
  add('h2',article,page.title).lang='en'
  const hint=add('div',article,officialExtension?'由浏览器中的沉浸式翻译处理。启用划词与悬停翻译后，选中单词或用扩展快捷键翻译当前段落。':'选词查义，或点「译本段」展开中文。图表与整页排版可在「原文」中查看。')
  hint.className='flowHint'
  if(officialExtension){
    const install=add('a',hint,' 安装与设置')
    install.href='https://immersivetranslate.com/zh-Hans/docs/installation/'
    install.target='_blank';install.rel='noopener'
  }
  add('h3',article,page.section).lang='en'
  page.paragraphs.forEach(([english,chinese],i)=>{
    const key=number+'-'+i
    const block=add('section',article,'')
    const original=add('p',block,english)
    original.lang='en';original.className='passage'
    if(officialExtension)return
    const toggle=add('button',block,'')
    const translation=add('p',block,chinese)
    translation.id='paragraph-'+key
    translation.lang='zh';translation.className='passage translation'
    toggle.setAttribute('aria-controls',translation.id)
    function update(){
      const open=expanded.has(key)
      toggle.textContent=open?'收起译文':'译本段'
      toggle.setAttribute('aria-expanded',String(open))
      translation.hidden=!open
    }
    toggle.onclick=()=>{if(expanded.has(key))expanded.delete(key);else expanded.add(key);update()}
    update()
  })
}
setVariant(variant)
if(officialExtension){
  document.querySelector('.switcher').hidden=true
  $('chatToggle').hidden=true
  document.querySelector('.mast small').textContent='官方扩展兼容性测试'
}
try {
  await Promise.all(Object.keys(langs).map(async lang=>{docs[lang]=await getDocument({url:'/'+lang+'.pdf'}).promise}))
  await paint()
} catch(err) { $('papers').textContent='示例 PDF 加载失败：'+err.message }
