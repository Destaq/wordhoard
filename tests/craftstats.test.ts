import test from 'node:test'
import assert from 'node:assert/strict'
import {compactAnalysis, decimal, esc, fold, note} from '../src/insights.ts'
import {castConnections, craftReport} from '../src/craftstats-view.ts'
import type {Project} from '../src/types.ts'
import {sceneLengths, scenes} from '../src/scenes.ts'

const helpers={decimal,esc,fold,note}
function analyze(...parts: string[]) {
  const {craft}=compactAnalysis(parts)
  assert.ok(craft)
  return craft
}

test('no chapters, empty scenes and journal selections leave no artificial findings',()=>{
  const {density,...empty}=analyze()
  assert.deepEqual(empty,{rows:[],pairs:[],gaps:[],worst:[]})
  assert.deepEqual(density.scores,[])
  const {rows}=analyze(' \n***\n 🌙 \n')
  assert.deepEqual(rows,[{person:null,name:null,first:null,last:null,ending:null,echoes:0,rate:0}])
  assert.equal(compactAnalysis(['No chapters here.'],false).craft,undefined)
})

test('narration excludes quoted speakers, keeps contractions and possessives, and marks ties',()=>{
  const {rows}=analyze(
    'I watched **Mara**. “She saw Theo, Theo, Theo,” she said. My hand shook.',
    'You see Mara and Theo. You’ll run to Theo’s house.',
    '„I have Mara.“ He answered her.', '«I have you.»', 'She watched me.',
    'We saw Ma*ra* and Theo.', "'You will,' they said."
  )
  assert.deepEqual(rows.map(r=>[r.person,r.name]),[
    ['first','Mara'],['second','Theo'],['third',null],[null,null],[null,null],['first',null],['third',null]
  ])
})

test('years, elisions and possessives do not start or interrupt dialogue',()=>{
  for (const start of ["It was '99.", "It was the '90s.", "It was 'til dawn.", "It was the boys' turn.",
    "It was '99 when 'twas cold.", "'She took the girls' coats. She left.'", "'Round the corner,' she said."]) {
    const {rows}=analyze(start+'\nI saw Mara. I waved to Mara. I laughed.')
    assert.equal(rows[0]?.person,'first',start)
    assert.equal(rows[0]?.name,'Mara',start)
  }
  assert.equal(compactAnalysis(["'Round the corner,' she said."]).quoted,3)
  for (const line of ["'I left in '99.'","'I lost 'em,' he said.","'I was born\nin '99.'"]) {
    const {rows}=analyze(line+'\nI saw Mara. I waved to Mara. I laughed.')
    assert.equal(rows[0]?.name,'Mara',line)
  }
})

test('continued dialogue excludes pronouns and cast names until the closing quote or a scene or chapter break',()=>{
  const {rows}=analyze(
    'She nodded.\n“I will go. I must.\n“You stay.”',
    'She told Mara, "I met Theo and Theo.\n\n"I will go."',
    '“I want\nI need you,” she said.',
    'She watched.\n“I heard ‘wait’. I must go.\n“I will leave.”',
    '“I will go. I must.\n***\nShe stayed.\n“I will wait.',
    'You listened.'
  )
  assert.deepEqual(rows.map(r=>r.person),['third','third','third','third','third','second'])
  assert.equal(rows[1]?.name,'Mara')
  assert.equal(rows[0]?.ending,'dialogue')
})

test('empty hash headings keep cast mentions together in one scene',()=>{
  const {pairs}=analyze('I saw Ilse.\n# \nI met Mara.\n#\nI saw Ilse.\n#\t\nI met Mara.')
  assert.deepEqual(pairs,[['Ilse and Mara',2]])
})

test('the outline, scene map and cast pairs share heading and marker boundaries',()=>{
  const text='I saw Ilse.\r\n## I met Mara.\r\n***\r\nI saw Ilse and Mara.\r\n***\r\n'
  assert.deepEqual(scenes(text).map(scene=>scene.words),[3,3,5,0])
  assert.deepEqual(sceneLengths(text),[3,3,5])
  assert.deepEqual(analyze(text).pairs,[['Ilse and Mara',1]])
})

test('a tab after an asterisk break keeps Craft in the same scenes as Outline',()=>{
  const text='\tI saw Ilse.\n*\n\tI saw Mara.'
  assert.deepEqual(scenes(text).map(scene=>scene.words),[3,3])
  assert.deepEqual(sceneLengths(text),[3,3])
  const {rows,pairs,worst}=analyze(text)
  assert.deepEqual(pairs,[])
  assert.deepEqual(rows[0]?.last,[text.lastIndexOf('\t'),text.length])
  assert.deepEqual(worst[0]?.hits.map(hit=>text.slice(...hit)),['saw','saw'])
})

test('a pair counts once per scene, across paragraphs, including names in speech',()=>{
  const {pairs}=analyze('I saw Ilse and Mara. Ilse waved.\nI saw Mara.\n* * *\nI asked Ilse.\n🌙\nI met Mara.\n“Where is Ilse?”',
    'I saw Theo.\n⁂\nI heard Ilse.')
  assert.deepEqual(pairs,[['Ilse and Mara',2]])
})

test('pairings use the ten cast names, while echoes exclude even less frequent detected names',()=>{
  const names='Ada Berta Carla Dora Elise Finn Greta Hugo Ilse Jori Karel'.split(' ')
  const {pairs,rows}=analyze('I saw '+names.join(' ')+' and '+names.join(' ')+'.')
  assert.equal(pairs.length,45)
  assert.ok(!pairs.some(([pair])=>pair.includes('Karel')))
  assert.equal(rows[0]?.echoes,0)
})

test('longest gaps exclude time before a first mention and include absences through the end',()=>{
  const result=analyze('I heard Ilse.', 'Rain.', 'I asked Sara for help.', 'I found Ilse.', 'Night.')
  assert.deepEqual(result.gaps,[{name:'Ilse',from:2,to:3},{name:'Sara',from:4,to:5}])
  assert.match(castConnections(result,'Scene',helpers),/Ilse absent from scenes 2–3/)
  assert.deepEqual(analyze('Night.', 'I found Ilse.', 'I heard Ilse.').gaps,[])
})

test('lines retain editor positions, skip scene breaks and distinguish all four endings',()=>{
  const text='\r\n* * *\r\n  Once,\r\n\r\n  **“Who?”**\r\n#\r\n'
  const {rows}=analyze(text,'Why?', 'She left.', 'She left town without another word.', '„Ahoj.“', '‘I can’t.’')
  const row=rows[0]
  assert.ok(row?.first && row.last)
  const normalized=text.replaceAll('\r\n','\n')
  assert.equal(normalized.slice(...row.first).trim(),'Once,')
  assert.equal(normalized.slice(...row.last).trim(),'**“Who?”**')
  assert.deepEqual(rows.map(row=>row.ending),['dialogue','question','short line','narration','dialogue','dialogue'])
})

test('echo distances include stopwords and exclude chapter boundaries, names and pronouns',()=>{
  const {rows,worst}=analyze('thrum '+'the '.repeat(39)+'thrum', 'thrum '+'the '.repeat(40)+'thrum',
    'thrum. I saw Ilse. Ilse’s ours. I’m here, I’m here. 23 23.')
  assert.deepEqual(rows.map(row=>row.echoes),[1,0,0])
  assert.equal(rows[0]?.rate,1000/41)
  assert.deepEqual(worst.map(r=>[r.word,r.distance]),[['thrum',40]])
})

test('a cluster gives one echo per repeat and outranks shorter, less frequent pairs',()=>{
  const {rows,worst}=analyze('drum drum. Rain in the rain, rain.\nrain rain rain.')
  assert.equal(rows[0]?.echoes,6)
  assert.deepEqual(worst.map(e=>[e.word,e.hits.length]),[['rain',6],['drum',2]])
  const tighter=analyze('stone and stone', 'stone stone').worst
  assert.equal(tighter[0]?.part,1)
  assert.equal(analyze('oak oak elm elm reed reed bell bell deer deer ink ink').worst.length,5)
})

test('jump offsets use editor characters across line endings, emoji, inline formatting and lowercasing',()=>{
  const raw='🌲 İpek\r\n*raš*elina and **rašelina**.'
  const echo=analyze(raw).worst[0]
  assert.ok(echo)
  assert.equal(echo.word,'rašelina')
  assert.deepEqual(echo.hits.map(hit=>raw.replaceAll('\r\n','\n').slice(...hit)),['raš*elina','rašelina'])
})

test('single-scene reports open the selected scene by id and escape both text and titles',()=>{
  const text='An &lt;unsafe&gt; opening.\n“Rain, rain.”'
  const story: Project={id:'story',title:'Story',kind:'story',archived:false,revision:1,updatedAt:1,
    chapters:[{id:'one',title:'Before',text:'Before'},{id:'two',title:'A & B',text}]}
  const html=craftReport(analyze(text),story,'two','Scene',helpers)
  assert.match(html,/Ends on dialogue/)
  assert.match(html,/data-open-chapter="two"/)
  assert.ok(html.includes('data-offset="'+text.lastIndexOf('rain')+'"'))
  assert.match(html,/A &amp; B/)
  assert.match(html,/&lt;unsafe&gt;/)
  assert.doesNotMatch(html,/<unsafe>|Before/)
  const current=story.chapters[1]
  assert.ok(current)
  current.title=''
  story.chapters.reverse()
  assert.match(craftReport(analyze(text),story,'two','Scene',helpers),/Scene 1/)
})

test('visible chapter prose drives scenes, dialogue, echoes and the positions in the editor',()=>{
  const source="**Simon**'s [thrum][map] <!-- still visible --> thrum.\n\n[^a]: she saw Mara and whispered thrum."
  const definition='[map]: https://example.org/thrum/echo'
  const {craft,total}=compactAnalysis([source,definition])
  assert.equal(total,5)
  assert.equal(craft?.rows[0]?.person,null)
  assert.equal(craft?.rows[0]?.rate,200)
  assert.equal(craft?.rows[1]?.first,null)
  assert.deepEqual(craft?.worst.map(({word,hits,distance})=>[word,distance,hits]),
    [['thrum',3,[[source.indexOf('thrum'),source.indexOf('thrum')+5],[source.indexOf('thrum.'),source.indexOf('thrum.')+5]]]])
})

test('a scene marker in a code fence preserves Markdown context on both sides',()=>{
  const source='```md\nTwo words.\n***\n[^label]: literal words.\n```\n\n[^hidden]: Footnote text.'
  assert.deepEqual(sceneLengths(source),[5])
  assert.equal(compactAnalysis([source]).total,5)
  const fenced='I saw Theo.\n~~~\n***\nI met Mara.\n~~~\nAn ending.'
  const text=fenced+'\n***\nI saw Ilse.'
  assert.deepEqual(scenes(text),[
    {start:0,title:'I saw Theo. *** I met Mara.…',words:8},
    {start:text.indexOf('I saw Ilse.'),title:'I saw Ilse.',words:3}
  ])
  assert.deepEqual(sceneLengths(text),[8,3])
  assert.deepEqual(analyze(text).pairs,[['Mara and Theo',1]])
})

test('echo jumps cover the editor spelling of decoded letters',()=>{
  const source='<p>pi&#110;k pink</p>\n\nhe&#108;lo hell&#111;'
  const {worst}=analyze(source)
  assert.deepEqual(worst.map(({hits})=>hits.map(span=>source.slice(...span))),
    [['pi&#110;k','pink'],['he&#108;lo','hell&#111;']])
})

test('a smart apostrophe in a year or elision leaves the entire scene in narration',()=>{
  const narration='\n'+'I saw Mara and waved. '.repeat(65)
  for (const start of ['It was the ‘90s.', 'In ‘99.', 'Wait ‘til dawn.', 'It’s ‘cause of the cold.', 'I told ‘em.']) {
    const {rows,density}=analyze(start+narration)
    assert.equal(rows[0]?.person,'first',start)
    assert.equal(rows[0]?.name,'Mara',start)
    assert.deepEqual(density.samples,analyze(start.replace('‘',"'")+narration).density.samples,start)
  }
  for (const line of ['In ‘99, we visited the boys’ school.', 'I waited ‘til my parents’ car arrived.']) {
    const {quoted,craft}=compactAnalysis([line])
    assert.equal(quoted,0,line)
    assert.equal(craft?.rows[0]?.person,'first',line)
  }
})

test('paired smart quotations keep speech, including elisions, without shifting echo jumps',()=>{
  for (const quote of ['‘90s’','‘Twas my wish,’','‘Round the bend, I’ll rest.’','‘I waited ‘til dawn.’']) {
    const raw=quote+' She saw **thrum** and thrum.'
    const {rows,worst}=analyze(raw)
    assert.equal(rows[0]?.person,'third',quote)
    assert.deepEqual(worst[0]?.hits.map(hit=>raw.slice(...hit)),['thrum','thrum'],quote)
    const spoken=compactAnalysis([quote])
    assert.equal(spoken.craft?.rows[0]?.ending,'dialogue',quote)
    assert.equal(spoken.quoted,spoken.total,quote)
  }
})

test('possessives and later contractions stay inside the same speech for dialogue, POV and density',()=>{
  const narration='She waited. '.repeat(150)
  const line='‘I left the boys’ school. I can’t go back. I’m done.’ She waited.'
  for (const text of [line,line.replace(/[‘’]/g,"'")]) {
    const {quoted,craft}=compactAnalysis([text])
    assert.equal(quoted,11,text)
    assert.equal(craft?.rows[0]?.person,'third',text)
    assert.deepEqual(analyze(text+narration).density.samples,analyze('She waited.'+narration).density.samples,text)
  }
})

test('continued speech counts through the closing line without crossing a scene break',()=>{
  const narration='She waited. '.repeat(150)
  for (const line of [
    '‘I left the boys’ school.\nI can’t go back. I’m done.’ She waited.',
    '‘I left the boys’ school.\n\n‘I can’t go back. I’m done.’ She waited.',
    '“I left the boys’ school.\n\n“I can’t go back. I’m done.” She waited.',
    "'I left the boys' school.\nI can't go back. I'm done.' She waited."
  ]) {
    const {quoted,craft}=compactAnalysis([line])
    assert.equal(quoted,11,line)
    assert.equal(craft?.rows[0]?.person,'third',line)
    assert.deepEqual(analyze(line+narration).density.samples,analyze('She waited.'+narration).density.samples,line)
  }
  const split=compactAnalysis(['“I left the school.\n***\nShe waited.”'])
  assert.equal(split.quoted,0)
  assert.equal(split.craft?.rows[0]?.person,'third')
})

test('repeated unquoted lines never steal the positions of a multiline blockquote',()=>{
  const source='> Rain falls.\n> I fled.\n***\nRain falls.\nI fled.'
  assert.deepEqual(sceneLengths(source),[4,4])
  const {rows,worst}=analyze(source)
  assert.deepEqual(rows[0]?.first,[0,13])
  assert.deepEqual(worst.find(e=>e.word==='fled')?.hits.map(([start])=>start),
    [source.indexOf('fled'),source.lastIndexOf('fled')])
})
