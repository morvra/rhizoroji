import fs from 'fs';
import sanitizeHtml from 'sanitize-html';

// Notes may contain raw HTML (including iframe embeds) and it should render
// in Rhizonote preview and here alike. Sanitizing strips scripts, event
// handlers and javascript: URLs while keeping ordinary markup.
// Keep this policy in sync with utils/sanitize.ts in morvra/rhizonote.
function sanitizeNoteHtml(html) {
  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'iframe', 'details', 'summary', 'img', 'input', 'ruby', 'rt', 'rp',
      'figure', 'figcaption', 'video', 'audio', 'source',
    ]),
    allowedAttributes: {
      '*': ['class', 'style', 'id', 'title'],
      a: ['href', 'target', 'rel'],
      img: ['src', 'alt', 'width', 'height', 'loading'],
      iframe: ['src', 'width', 'height', 'allow', 'allowfullscreen', 'frameborder', 'loading'],
      details: ['open'],
      input: ['type', 'checked', 'disabled'],
      td: ['align', 'colspan', 'rowspan'],
      th: ['align', 'colspan', 'rowspan'],
      ol: ['start'],
      source: ['src', 'type'],
      video: ['src', 'controls', 'width', 'height', 'poster'],
      audio: ['src', 'controls'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'data'],
      iframe: ['http', 'https'],
    },
  });
}

function escapeHtml(text) {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const youtubeIdFromLine = (line) => {
  const t = line.trim();
  if (!/^https?:\/\/\S+$/.test(t)) return null;
  const m = t.match(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?[^#]*v=|shorts\/|live\/|embed\/)|youtu\.be\/|youtube-nocookie\.com\/embed\/)([A-Za-z0-9_-]{6,})/);
  return m ? m[1] : null;
};
const xPostUrlFromLine = (line) => {
  const t = line.trim();
  return /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/[^/]+\/status\/\d+/.test(t) ? t : null;
};
// A line of only 2+ images (linked images included) renders as a
// horizontal row (.img-row): equal height, no cropping, wraps when it
// doesn't fit. Fenced code is already extracted to placeholders before
// this runs, so rows inside fences never convert.
const IMAGE_ROW_ITEM = /\[!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\]\(([^)\s]+)\)|!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const imageRowHtml = (line) => {
  const items = [];
  let covered = '';
  let lastEnd = 0;
  IMAGE_ROW_ITEM.lastIndex = 0;
  let match;
  while ((match = IMAGE_ROW_ITEM.exec(line)) !== null) {
    covered += line.slice(lastEnd, match.index);
    lastEnd = match.index + match[0].length;
    if (match[3] !== undefined) items.push({ alt: match[1], src: match[2], href: match[3] });
    else items.push({ alt: match[4], src: match[5] });
  }
  covered += line.slice(lastEnd);
  if (items.length < 2 || covered.trim() !== '') return null;
  const imgs = items.map((item) => {
    const img = `<img src="${escapeHtml(item.src)}" alt="${escapeHtml(item.alt)}" loading="lazy">`;
    return item.href
      ? `<a href="${escapeHtml(item.href)}" target="_blank" rel="noopener">${img}</a>`
      : img;
  }).join('');
  return `<div class="img-row">${imgs}</div>`;
};
// X oEmbed HTML prefetched at build time (static embed, no widgets.js).
const xEmbeds = new Map();
async function prefetchXEmbeds(notes) {
  const urls = new Set();
  for (const note of notes) {
    for (const line of (note.content || '').split('\n')) {
      const u = xPostUrlFromLine(line);
      if (u) urls.add(u);
    }
  }
  for (const url of urls) {
    try {
      const res = await fetch(`https://publish.twitter.com/oembed?omit_script=true&dnt=true&url=${encodeURIComponent(url)}`);
      if (res.ok) {
        const data = await res.json();
        if (data.html) xEmbeds.set(url, data.html);
      }
    } catch { /* fall back to plain link */ }
  }
}

function renderMarkdownToHTML(content, allNotes) {
  // コードブロックを一時退避
  const codeBlocks = [];
  // The fence's language tag (```ts) is metadata, not code: drop it,
  // matching Rhizonote's Reading view.
  let html = content.replace(/```[^\n`]*\n([\s\S]*?)```/g, (match, code) => {
    const index = codeBlocks.length;
    codeBlocks.push(code.replace(/\n$/, ''));
    return `__CODE_BLOCK_${index}__`;
  });
  html = html.replace(/```([\s\S]*?)```/g, (match, code) => {
    const index = codeBlocks.length;
    codeBlocks.push(code);
    return `__CODE_BLOCK_${index}__`;
  });

  // インラインコードを一時退避
  const inlineCodes = [];
  html = html.replace(/`([^`]+)`/g, (match, code) => {
    const index = inlineCodes.length;
    inlineCodes.push(code);
    return `__INLINE_CODE_${index}__`;
  });

  // YouTube / X の素URL行を埋め込みに
  html = html.split('\n').map((line) => {
    const yt = youtubeIdFromLine(line);
    if (yt) return `<div class="yt-embed" style="position:relative;aspect-ratio:16/9;max-width:100%;margin:8px 0"><iframe src="https://www.youtube-nocookie.com/embed/${yt}" title="YouTube" loading="lazy" allowfullscreen style="position:absolute;inset:0;width:100%;height:100%;border:0;border-radius:8px"></iframe></div>`;
    const x = xPostUrlFromLine(line);
    if (x && xEmbeds.has(x)) return xEmbeds.get(x);
    const imgRow = imageRowHtml(line);
    if (imgRow) return imgRow;
    return line;
  }).join('\n');

  // 見出し
  html = html
    .replace(/^### (.*$)/gm, '<h3>$1</h3>')
    .replace(/^## (.*$)/gm, '<h2>$1</h2>')
    .replace(/^# (.*$)/gm, '<h1>$1</h1>');

  // 装飾
  html = html
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    .replace(/~~(.*?)~~/g, '<del>$1</del>');

  // 水平線
  html = html.replace(/^(---|\*\*\*)$/gm, '<hr>');

  // 行ごとに処理
  const lines = html.split('\n');
  const processedLines = [];
  
  let inTable = false;
  let tableBuffer = [];
  let inBlockquote = false;
  let blockquoteBuffer = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    
    // 表の処理
    if (line.includes('|')) {
      if (inBlockquote) {
        processedLines.push(`<blockquote>${blockquoteBuffer.join('<br>')}</blockquote>`);
        inBlockquote = false;
        blockquoteBuffer = [];
      }
      
      if (!inTable) {
        inTable = true;
        tableBuffer = [];
      }
      tableBuffer.push(line);
      continue;
    } else if (inTable) {
      processedLines.push(renderTable(tableBuffer));
      inTable = false;
      tableBuffer = [];
    }

    // 引用の処理
    if (line.startsWith('> ')) {
      if (!inBlockquote) {
        inBlockquote = true;
        blockquoteBuffer = [];
      }
      blockquoteBuffer.push(line.substring(2));
      continue;
    } else if (inBlockquote) {
      processedLines.push(`<blockquote>${blockquoteBuffer.join('<br>')}</blockquote>`);
      inBlockquote = false;
      blockquoteBuffer = [];
    }

    // その他の行
    processedLines.push(line);
  }

  // 残りの引用があれば処理
  if (inBlockquote) {
    processedLines.push(`<blockquote>${blockquoteBuffer.join('<br>')}</blockquote>`);
  }

  // 残りの表があれば処理
  if (inTable) {
    processedLines.push(renderTable(tableBuffer));
  }

  html = processedLines.join('\n');

  // リストを構造化（入れ子対応）
  html = processNestedLists(html);

  // Markdown リンクと画像（URLリンク化の前に処理）
  html = html.replace(/\[!\[([^\]]*)\]\(([^)]+)\)\]\(([^)]+)\)/g, '<a href="$3" target="_blank" rel="noopener"><img src="$2" alt="$1"></a>');
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1">');
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');

  // 素の URL をリンク化（画像処理の後）
  html = html.replace(/(?<!href="|src="|<img src=")(?<!<a href=")(https?:\/\/[^\s<]+)(?!">)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');

  // Wikiリンク
  html = html.replace(/\[\[(.*?)\]\]/g, (match, title) => {
    const target = allNotes.find(n => n.title === title);
    return target 
      ? `<a href="${target.id}.html" class="wiki-link">[[${title}]]</a>`
      : title;
  });

  // コードブロックを復元
  codeBlocks.forEach((code, index) => {
    html = html.replace(`__CODE_BLOCK_${index}__`,
      `<pre><code>${escapeHtml(code)}</code></pre>`);
  });

  // インラインコードを復元
  inlineCodes.forEach((code, index) => {
    html = html.replace(`__INLINE_CODE_${index}__`,
      `<code>${escapeHtml(code)}</code>`);
  });

  // 段落と改行:
  // - 空行で区切られた通常テキストは <p> 段落にする
  // - 段落内の単独改行は <br> でそのまま改行する
  // - 空行が2つ以上続く分は、段落の間に <br> を足して空きを保つ
  // - 見出し・リスト・引用などのブロック要素の前後の改行は落として、
  //   余白はCSSのマージンで付ける（エディタで見た感じに寄せる）
  // リンク付き画像は段落化で <a> と <img> に割れないよう退避する
  const linkedImages = [];
  html = html.replace(/<a href="[^"]*"[^>]*><img [^>]*><\/a>/g, (m) => {
    linkedImages.push(m);
    return `__LINKED_IMG_${linkedImages.length - 1}__`;
  });

  const blockTags = 'h[1-6]|ul|ol|li|blockquote|pre|table|thead|tbody|tr|hr|div|figure|figcaption|details|summary|img|iframe|video|p';
  // 空行なしでリスト・画像に続くテキストは説明文（lead-in）として印を付ける
  html = html.replace(/([^\n])\n(<(?:ul|ol|img)\b)/g, '$1<!--lead-in-->$2');
  html = html
    .replace(new RegExp(`\\n+(</?(?:${blockTags})\\b[^>]*>)`, 'g'), '$1')
    .replace(new RegExp(`(</?(?:${blockTags})\\b[^>]*>)\\n+`, 'g'), '$1')
    .replace(/^\n+|\n+$/g, '');

  // ブロック要素の外にある通常テキストだけを段落化する（入れ子は深さで追跡）
  const paragraphize = (text) => text.split(/(\n{2,})/).map((chunk, i) => {
    if (i % 2 === 1) {
      // 空行の区切り: 2つ目以降の空行ぶんだけ <br> を足す
      const extra = chunk.length - 2;
      return extra > 0 ? '<br>'.repeat(extra) : '';
    }
    let trimmed = chunk.replace(/^\n+|\n+$/g, '');
    if (!trimmed.trim()) return '';
    const isLeadIn = trimmed.endsWith('<!--lead-in-->');
    if (isLeadIn) trimmed = trimmed.slice(0, -'<!--lead-in-->'.length);
    return `<p${isLeadIn ? ' class="lead-in"' : ''}>${trimmed.replace(/\n/g, '<br>')}</p>`;
  }).join('');

  const blockTagRe = new RegExp(`</?(?:${blockTags})\\b[^>]*>`, 'g');
  let result = '';
  let depth = 0;
  let lastIndex = 0;
  let match;
  while ((match = blockTagRe.exec(html)) !== null) {
    const textBefore = html.slice(lastIndex, match.index);
    result += depth === 0 ? paragraphize(textBefore) : textBefore;
    const tag = match[0];
    const isClosing = tag.startsWith('</');
    const isVoid = /^<(hr|img)\b/.test(tag) || tag.endsWith('/>');
    if (!isVoid) depth += isClosing ? -1 : 1;
    if (depth < 0) depth = 0;
    result += tag;
    lastIndex = match.index + tag.length;
  }
  const tail = html.slice(lastIndex);
  result += depth === 0 ? paragraphize(tail) : tail;
  html = result;

  linkedImages.forEach((img, index) => {
    html = html.replace(`__LINKED_IMG_${index}__`, img);
  });

  return sanitizeNoteHtml(html);
}

function renderTable(lines) {
  if (lines.length < 2) return lines.join('\n');

  const rows = lines.map(line => 
    line.split('|')
      .map(cell => cell.trim())
      .filter((cell, i, arr) => i > 0 && i < arr.length - 1)
  );

  const isSeparator = rows[1] && rows[1].every(cell => /^:?-+:?$/.test(cell));

  let html = '<table>';

  if (isSeparator) {
    html += '<thead><tr>';
    rows[0].forEach(cell => {
      html += `<th>${cell}</th>`;
    });
    html += '</tr></thead><tbody>';

    for (let i = 2; i < rows.length; i++) {
      html += '<tr>';
      rows[i].forEach(cell => {
        html += `<td>${cell}</td>`;
      });
      html += '</tr>';
    }
  } else {
    html += '<tbody>';
    rows.forEach(row => {
      html += '<tr>';
      row.forEach(cell => {
        html += `<td>${cell}</td>`;
      });
      html += '</tr>';
    });
  }

  html += '</tbody></table>';
  return html;
}

function processNestedLists(html) {
  const lines = html.split('\n');
  const result = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    
    const taskMatch = line.match(/^(\s*)- \[([ x])\] (.*)$/);
    if (taskMatch) {
      const listBlock = extractListBlock(lines, i, 'task');
      result.push(buildNestedList(listBlock, 'task'));
      i += listBlock.length;
      continue;
    }

    const ulMatch = line.match(/^(\s*)- (.*)$/);
    if (ulMatch) {
      const listBlock = extractListBlock(lines, i, 'ul');
      result.push(buildNestedList(listBlock, 'ul'));
      i += listBlock.length;
      continue;
    }

    const olMatch = line.match(/^(\s*)\d+\. (.*)$/);
    if (olMatch) {
      const listBlock = extractListBlock(lines, i, 'ol');
      result.push(buildNestedList(listBlock, 'ol'));
      i += listBlock.length;
      continue;
    }

    result.push(line);
    i++;
  }

  return result.join('\n');
}

function extractListBlock(lines, startIndex, type) {
  const block = [];
  let regex;
  
  if (type === 'task') {
    regex = /^(\s*)- \[([ x])\] (.*)$/;
  } else if (type === 'ul') {
    regex = /^(\s*)- (.*)$/;
  } else {
    regex = /^(\s*)\d+\. (.*)$/;
  }

  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i];
    if (regex.test(line)) {
      block.push(line);
    } else if (line.trim() === '') {
      break;
    } else {
      break;
    }
  }

  return block;
}

function buildNestedList(lines, type) {
  if (lines.length === 0) return '';

  const items = lines.map(line => {
    let match;
    if (type === 'task') {
      match = line.match(/^(\s*)- \[([ x])\] (.*)$/);
      return {
        indent: match[1].length,
        checked: match[2] === 'x',
        text: match[3]
      };
    } else if (type === 'ul') {
      match = line.match(/^(\s*)- (.*)$/);
      return {
        indent: match[1].length,
        text: match[2]
      };
    } else {
      match = line.match(/^(\s*)\d+\. (.*)$/);
      return {
        indent: match[1].length,
        text: match[2]
      };
    }
  });

  const listTag = type === 'task' ? 'ul' : type;
  const listClass = type === 'task' ? ' class="task-list"' : '';

  function buildTree(items, currentIndent = 0) {
    let html = `<${listTag}${currentIndent === 0 ? listClass : ''}>`;
    let i = 0;

    while (i < items.length) {
      const item = items[i];

      if (item.indent < currentIndent) {
        break;
      }

      if (item.indent === currentIndent) {
        if (type === 'task') {
          html += `<li class="${item.checked ? 'done' : ''}">`;
          html += `<svg class="task-icon" width="16" height="16" viewBox="0 0 16 16" fill="none"><rect x="2" y="2" width="12" height="12" rx="2" stroke="currentColor" stroke-width="1.5"/>${item.checked ? '<path d="M4.5 8L7 10.5L11.5 5.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>' : ''}</svg>`;
          html += item.text;
        } else {
          html += `<li>${item.text}`;
        }

        if (i + 1 < items.length && items[i + 1].indent > currentIndent) {
          const nestedItems = [];
          let j = i + 1;
          while (j < items.length && items[j].indent > currentIndent) {
            nestedItems.push(items[j]);
            j++;
          }
          html += buildTree(nestedItems, currentIndent + 2);
          i = j;
        } else {
          i++;
        }

        html += '</li>';
      } else {
        i++;
      }
    }

    html += `</${listTag}>`;
    return html;
  }

  return buildTree(items);
}

function findRelatedNotes(note, allNotes) {
  const result = {
    outgoing: [],      // このノートから他へのリンク
    backlinks: [],     // 他のノートからこのノートへのリンク
    twoHop: new Map()  // 2-hop links (hub noteをキーにした Map)
  };
  
  // 1. Outgoing links（本文内のWikiリンク）
  const wikiLinkRegex = /\[\[(.*?)\]\]/g;
  let match;
  const linkedTitles = new Set();
  
  while ((match = wikiLinkRegex.exec(note.content)) !== null) {
    linkedTitles.add(match[1]);
  }
  
  linkedTitles.forEach(title => {
    const target = allNotes.find(n => n.title === title);
    if (target && target.id !== note.id) {
      result.outgoing.push(target);
    }
    // Ghost noteは追加しない（表示させないため）
  });
  
  // 2. Backlinks（このノートへのリンク）
  const titleRegex = new RegExp(`\\[\\[${note.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\]`);
  
  allNotes.forEach(other => {
    if (other.id === note.id) return;
    if (titleRegex.test(other.content)) {
      result.backlinks.push(other);
    }
  });
  
  // 3. Direct references（Outgoing + Backlinks の統合リスト、重複なし）
  const directIds = new Set([
    ...result.outgoing.filter(n => !n.isGhost).map(n => n.id),
    ...result.backlinks.map(n => n.id)
  ]);
  
  // 4. 2-hop links（Related via...）
  const directNotes = [
    ...result.outgoing.filter(n => !n.isGhost),
    ...result.backlinks
  ].filter((n, i, self) => i === self.findIndex(s2 => s2.id === n.id));
  const assignedIds = new Set();
  
  directNotes.forEach(directNote => {
    const relatedViaThis = [];
    
    if (directNote.isGhost) return;
    
    // directNote の Outgoing
    const directNoteLinks = new Set();
    let m;
    while ((m = wikiLinkRegex.exec(directNote.content)) !== null) {
      directNoteLinks.add(m[1]);
    }
    
    directNoteLinks.forEach(linkedTitle => {
      if (linkedTitle === note.title) return;
      if (linkedTitle === directNote.title) return;
      
      const target = allNotes.find(n => n.title === linkedTitle);
      if (target && target.id !== note.id && !directIds.has(target.id)) {
        relatedViaThis.push(target);
      }
      // Ghost noteは追加しない
    });
    
    // directNote への Backlinks
    const directNoteTitleRegex = new RegExp(`\\[\\[${directNote.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\]\\]`);
    
    allNotes.forEach(other => {
      if (other.id === note.id) return;
      if (other.id === directNote.id) return;
      if (directIds.has(other.id)) return;
      
      if (directNoteTitleRegex.test(other.content)) {
        relatedViaThis.push(other);
      }
    });
    
    // 重複削除（他グループに出たものは出さない。最初のグループだけ）
    const uniqueRelated = relatedViaThis.filter((n, i, self) =>
      i === self.findIndex(s => s.title === n.title) && !assignedIds.has(n.id)
    );
    uniqueRelated.forEach(n => assignedIds.add(n.id));
    
    if (uniqueRelated.length > 0) {
      result.twoHop.set(directNote, uniqueRelated);
    }
  });

  // 実在しないリンク先（ゴースト）でも、複数の公開ノートから
  // リンクされていれば Related via の見出しとして出す。
  // 例: AとBが[[X]]を共有していたら、Aのページに via X でBが出る。
  const existingTitles = new Set(allNotes.map(n => n.title));
  const linksOf = (n) => {
    const set = new Set();
    const re = /\[\[(.*?)\]\]/g;
    let m;
    while ((m = re.exec(n.content)) !== null) set.add(m[1]);
    return set;
  };
  const ghostCandidates = new Set();
  linksOf(note).forEach(link => {
    if (link !== note.title && !existingTitles.has(link)) ghostCandidates.add(link);
  });
  const ghostGroups = [];
  ghostCandidates.forEach(ghostTitle => {
    const linking = allNotes.filter(n => n.id !== note.id && linksOf(n).has(ghostTitle));
    const total = linking.length + (linksOf(note).has(ghostTitle) ? 1 : 0);
    if (total < 2 || linking.length === 0) return;
    // 同じノートは関連リンク全体で1回だけ出す
    const cards = linking
      .filter(n => !directIds.has(n.id) && !assignedIds.has(n.id))
      .sort((a, b) => (b.metadata?.updated || 0) - (a.metadata?.updated || 0));
    if (cards.length === 0) return;
    cards.forEach(n => assignedIds.add(n.id));
    ghostGroups.push({ title: ghostTitle, cards, total });
  });
  ghostGroups
    .sort((a, b) => b.total - a.total || a.title.localeCompare(b.title))
    .forEach(g => {
      result.twoHop.set({ id: null, title: g.title, isGhost: true }, g.cards);
    });

  return result;
}

async function buildSite() {
  console.log('🏗️  Building static site...');
  
  if (!fs.existsSync('data/notes.json')) {
    console.log('⚠️  No notes.json found. Skipping build.');
    return;
  }
  
  const notes = JSON.parse(fs.readFileSync('data/notes.json', 'utf-8'));
  await prefetchXEmbeds(notes);
  
  if (notes.length === 0) {
    console.log('⚠️  No published notes found. Skipping build.');
    return;
  }
  
  if (!fs.existsSync('public')) {
    fs.mkdirSync('public');
  }
  
  // ファビコンSVGを生成
  const faviconSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <!-- 湯気 -->
  <path fill="none" stroke="#96c188" stroke-width="3" stroke-linecap="round" d="M24 16 Q21 11 24 6"/>
  <path fill="none" stroke="#96c188" stroke-width="3" stroke-linecap="round" d="M38 16 Q35 11 38 6"/>
  <!-- 茶碗 -->
  <path fill="#4c7036" d="M8 26 L56 26 C56 26 54 44 46 51 C41 55 23 55 18 51 C10 44 8 26 8 26 Z"/>
  <!-- 抹茶の表面 -->
  <ellipse cx="32" cy="26" rx="24" ry="5" fill="#96c188"/>
  <!-- 泡の渦 -->
  <path fill="none" stroke="#eef5e4" stroke-width="2.4" stroke-linecap="round" d="M20 26 Q26 22.5 33 25 Q39 27 44 25"/>
  <!-- 高台 -->
  <path fill="#3a5829" d="M24 55 L40 55 L38 59 L26 59 Z"/>
</svg>`;

  fs.writeFileSync('public/favicon.svg', faviconSvg);
  
  // フォルダ構造を構築
  function buildFolderStructure(notes) {
    const folders = new Map();
    const rootNotes = [];
    
    notes.forEach(note => {
      const folderName = note.folderName;
      
      if (folderName) {
        // フォルダあり
        if (!folders.has(folderName)) {
          folders.set(folderName, []);
        }
        folders.get(folderName).push(note);
      } else {
        // フォルダなし（Root）
        rootNotes.push(note);
      }
    });
    
    // フォルダはアルファベット順、ノートは更新日の新しい順
    const byUpdatedDesc = (a, b) => (b.metadata?.updated || 0) - (a.metadata?.updated || 0);
    const sortedFolders = Array.from(folders.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, notes]) => ({ name, notes: notes.sort(byUpdatedDesc) }));
    rootNotes.sort(byUpdatedDesc);
    
    return { folders: sortedFolders, rootNotes };
  }
  
  // 共通のヘッダー・サイドバーHTML生成
function generateCommonHTML(currentNoteId = null) {
  const { folders: folderList, rootNotes } = buildFolderStructure(notes.filter(n => !(n.folderName === 'Rhizoroji' && n.title === 'Top')));
  
  return {
    header: `
      <header>
        <div class="header-content">
          <button class="menu-button" onclick="toggleSidebar()">
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M3 12h18M3 6h18M3 18h18"/>
            </svg>
          </button>
          <a href="index.html" class="site-title">🍵Rhizoroji</a>
          <div class="header-actions">
            <button class="search-button" onclick="toggleSearch()" title="Search (Ctrl+K)">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <circle cx="11" cy="11" r="8"/>
                <path d="M21 21l-4.35-4.35"/>
              </svg>
            </button>
            <button class="random-button" onclick="openRandomNote()" title="Random Note">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>
              </svg>
            </button>
          </div>
        </div>
      </header>
      <div class="overlay" onclick="toggleSidebar()"></div>
      <div class="search-modal" id="searchModal" onclick="closeSearchOnOverlay(event)">
        <div class="search-modal-content">
          <div class="search-input-wrapper">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="11" cy="11" r="8"/>
              <path d="M21 21l-4.35-4.35"/>
            </svg>
            <input type="text" id="searchInput" placeholder="Search notes..." autocomplete="off">
            <button class="search-close" onclick="toggleSearch()">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                <path d="M18 6L6 18M6 6l12 12"/>
              </svg>
            </button>
          </div>
          <div class="search-results" id="searchResults"></div>
        </div>
      </div>
`,
    sidebar: `
      <aside class="sidebar" id="sidebar">
        <button class="sidebar-theme-toggle" onclick="toggleTheme()" title="Toggle theme">
          <svg class="sun-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>
          <svg class="moon-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          <span>テーマ切替</span>
        </button>
        ${folderList.map(folder => `
          <div class="folder-section">
            <div class="folder-header" onclick="toggleFolder(this)">
              <svg class="folder-icon" viewBox="0 0 16 16" fill="currentColor">
                <path d="M6 4L12 8L6 12V4Z"/>
              </svg>
              <span>${folder.name}</span>
            </div>
            <ul class="folder-notes">
              ${folder.notes.map(n => `<li><a href="${n.id}.html" ${n.id === currentNoteId ? 'class="active"' : ''}>${n.title}</a></li>`).join('')}
            </ul>
          </div>
        `).join('')}
        
        ${rootNotes.length > 0 ? `
          <div class="folder-section">
            <ul class="folder-notes" style="max-height: none;">
              ${rootNotes.map(n => `<li><a href="${n.id}.html" ${n.id === currentNoteId ? 'class="active"' : ''}>${n.title}</a></li>`).join('')}
            </ul>
          </div>
        ` : ''}
      </aside>
    `,
    styles: `
      :root {
        /* 和紙と抹茶 */
        --bg-primary: #faf6ec;
        --bg-secondary: #fffdf6;
        --bg-tertiary: #f1ead6;
        --text-primary: #2f3527;
        --text-secondary: #5f6a55;
        --text-tertiary: #97a18a;
        --border-primary: #e3dcc6;
        --border-secondary: #cfc5a6;
        --accent-primary: #4c7036;
        --accent-secondary: #96c188;
        --accent-soft: rgba(150, 193, 136, 0.28);
        --link-color: #4c7036;
        --shadow-sm: rgba(76, 90, 54, 0.08);
        --shadow-md: rgba(76, 90, 54, 0.16);
        --code-bg: #f1ead6;
        --code-text: #2f3527;
        --overlay-bg: rgba(47, 53, 39, 0.45);
      }
      
      [data-theme="dark"] {
        /* 夜の茶室 */
        --bg-primary: #1a2016;
        --bg-secondary: #232b1d;
        --bg-tertiary: #2c3624;
        --text-primary: #ece7d8;
        --text-secondary: #b9c2a8;
        --text-tertiary: #84916f;
        --border-primary: #39442d;
        --border-secondary: #4c5a3a;
        --accent-primary: #96c188;
        --accent-secondary: #b5d6a4;
        --accent-soft: rgba(150, 193, 136, 0.2);
        --link-color: #b5d6a4;
        --shadow-sm: rgba(0,0,0,0.3);
        --shadow-md: rgba(0,0,0,0.5);
        --code-bg: #2c3624;
        --code-text: #ece7d8;
        --overlay-bg: rgba(0, 0, 0, 0.7);
      }
      
      * {
        margin: 0;
        padding: 0;
        box-sizing: border-box;
        transition: background-color 0.2s ease, color 0.2s ease, border-color 0.2s ease;
      }
      body {
        font-family: "LINE Seed JP", "Noto Sans JP", "Hiragino Sans", "Yu Gothic", system-ui, -apple-system, sans-serif;
        font-feature-settings: "palt";
        background-color: var(--bg-primary);
        /* 和紙の質感: 微細な繊維ノイズ */
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3CfeColorMatrix type='matrix' values='0 0 0 0 0.45 0 0 0 0 0.42 0 0 0 0 0.28 0 0 0 0.05 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E");
        color: var(--text-primary);
        scrollbar-gutter: stable;
        line-height: 1.75;
      }
      [data-theme="dark"] body {
        background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3CfeColorMatrix type='matrix' values='0 0 0 0 0.85 0 0 0 0 0.88 0 0 0 0 0.7 0 0 0 0.04 0'/%3E%3C/filter%3E%3Crect width='160' height='160' filter='url(%23n)'/%3E%3C/svg%3E");
      }
      
      /* スクロールバーのスタイル統一 */
      ::-webkit-scrollbar {
        width: 8px;
        height: 8px;
      }
      ::-webkit-scrollbar-track {
        background: transparent;
      }
      ::-webkit-scrollbar-thumb {
        background: var(--border-secondary);
        border-radius: 4px;
      }
      ::-webkit-scrollbar-thumb:hover {
        background: var(--text-tertiary);
      }
      * {
        scrollbar-width: thin;
        scrollbar-color: var(--border-secondary) transparent;
      }
      
      /* ヘッダー */
      header {
        background: var(--bg-secondary);
        border-bottom: 1px solid var(--border-primary);
        padding: .5rem 1rem;
        position: sticky;
        top: 0;
        z-index: 100;
      }
      .header-content {
        max-width: 1400px;
        margin: 0 auto;
        display: grid;
        grid-template-columns: 1fr auto 1fr;
        align-items: center;
      }
      .header-content .menu-button { justify-self: start; }
      .header-actions {
        display: flex;
        gap: 0.5rem;
        justify-self: end;
      }
      .sidebar-theme-toggle {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        width: calc(100% - 1rem);
        margin: 0 0.5rem 1rem;
        padding: 0.5rem;
        background: none;
        border: 1px solid var(--border-primary);
        border-radius: 2px;
        color: var(--text-secondary);
        font-size: 0.875rem;
        cursor: pointer;
      }
      .sidebar-theme-toggle:hover { background: var(--bg-tertiary); color: var(--text-primary); }
      .sidebar-theme-toggle .sun-icon { display: none; }
      .sidebar-theme-toggle .moon-icon { display: block; }
      [data-theme="dark"] .sidebar-theme-toggle .sun-icon { display: block; }
      [data-theme="dark"] .sidebar-theme-toggle .moon-icon { display: none; }
      .site-title {
        font-size: 1.5rem;
        font-weight: 700;
        letter-spacing: 0.04em;
        color: var(--accent-primary);
        text-decoration: none;
      }
      .site-title:hover {
        text-decoration: none;
        background: none;
      }
      .menu-button {
        background: none;
        border: none;
        cursor: pointer;
        padding: 0.5rem;
        color: var(--text-secondary);
        transition: color 0.2s;
      }
      .menu-button:hover {
        color: var(--text-primary);
      }
      .theme-toggle {
        background: none;
        border: none;
        cursor: pointer;
        padding: 0.5rem;
        color: var(--text-secondary);
        transition: color 0.2s;
        display: flex;
        align-items: center;
        position: relative;
      }
      .theme-toggle:hover {
        color: var(--accent-primary);
      }
      .theme-toggle .sun-icon {
        display: block;
      }
      .theme-toggle .moon-icon {
        display: none;
      }
      [data-theme="dark"] .theme-toggle .sun-icon {
        display: none;
      }
      [data-theme="dark"] .theme-toggle .moon-icon {
        display: block;
      }
      .random-button {
        background: none;
        border: none;
        cursor: pointer;
        padding: 0.5rem;
        color: var(--text-secondary);
        transition: color 0.2s;
        display: flex;
        align-items: center;
      }
      .random-button:hover {
        color: var(--accent-primary);
      }
      .search-button {
        background: none;
        border: none;
        cursor: pointer;
        padding: 0.5rem;
        color: var(--text-secondary);
        transition: color 0.2s;
        display: flex;
        align-items: center;
      }
      .search-button:hover {
        color: var(--accent-primary);
      }
      
      /* 検索モーダル */
      .search-modal {
        display: none;
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: 100%;
        background: var(--overlay-bg);
        z-index: 200;
        padding: 2rem;
        align-items: flex-start;
        justify-content: center;
        padding-top: 10vh;
      }
      .search-modal.show {
        display: flex;
      }
      .search-modal-content {
        background: var(--bg-secondary);
        box-shadow: 0 10px 40px var(--shadow-md);
        width: 100%;
        max-width: 600px;
        max-height: 70vh;
        display: flex;
        flex-direction: column;
      }
      .search-input-wrapper {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        padding: 1rem 1.25rem;
      }
      .search-input-wrapper svg:first-child {
        color: var(--text-tertiary);
        flex-shrink: 0;
      }
      .search-input-wrapper input {
        flex: 1;
        border: none;
        outline: none;
        font-size: 1rem;
        color: var(--text-primary);
        background: transparent;
      }
      .search-close {
        background: none;
        border: none;
        cursor: pointer;
        padding: 0.25rem;
        color: var(--text-tertiary);
        display: flex;
        align-items: center;
        transition: color 0.2s;
      }
      .search-close:hover {
        color: var(--text-primary);
      }
      .search-results {
        overflow-y: auto;
        max-height: calc(70vh - 4rem);
      }
      .search-result-item {
        padding: 0.875rem 1.25rem;
        border-bottom: 1px solid var(--border-primary);
        cursor: pointer;
        transition: background 0.2s;
        text-decoration: none;
        display: block;
        color: inherit;
      }
      .search-result-item:hover {
        background: var(--bg-tertiary);
      }
      .search-result-item:last-child {
        border-bottom: none;
      }
      .search-result-title {
        font-weight: 600;
        color: var(--text-primary);
        margin-bottom: 0.25rem;
      }
      .search-result-snippet {
        font-size: 0.875rem;
        color: var(--text-secondary);
        line-height: 1.4;
      }
      .search-result-highlight {
        background: var(--accent-soft);
        font-weight: 600;
        color: var(--accent-primary);
      }
      .search-no-results {
        padding: 2rem;
        text-align: center;
        color: var(--text-tertiary);
      }
      
      /* サイドバー */
      .sidebar {
        position: fixed;
        top: 61px;
        left: 0;
        width: 280px;
        height: calc(100vh - 61px);
        background: var(--bg-secondary);
        border-right: 1px solid var(--border-primary);
        overflow-y: auto;
        scrollbar-gutter: stable;
        padding: 1rem 0;
        transition: transform 0.3s ease;
      }
      .sidebar.closed {
        transform: translateX(-100%);
      }
      @media (min-width: 769px) {
        [data-sidebar="closed"] .sidebar {
          transform: translateX(-100%);
        }
        [data-sidebar="closed"] main {
          margin-left: 0;
        }
      }
      
      .folder-section {
        margin-bottom: 1rem;
        border-bottom: 1px solid var(--border-primary);
      }
      .folder-header {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--text-secondary);
        text-transform: uppercase;
        letter-spacing: 0.05em;
        cursor: pointer;
        user-select: none;
        padding: 0.3rem;
        transition: background-color 0.2s;
      }
      .folder-header:hover {
        background: var(--bg-tertiary);
      }
      .folder-icon {
        width: 14px;
        height: 14px;
        transition: transform 0.2s;
        flex-shrink: 0;
        color: var(--text-secondary);
        transform: rotate(90deg);
      }
      .folder-icon.collapsed {
        transform: rotate(0deg);
      }
      .folder-notes {
        list-style: none;
        max-height: 1000px;
        padding-left: 0;
        margin: 0;
        overflow: hidden;
        transition: max-height 0.3s ease;
      }
      .folder-notes.collapsed {
        max-height: 0;
      }
      .folder-notes li {
        margin: 0;
        padding: 0;
      }
      .folder-notes a {
        color: var(--text-secondary);
        text-decoration: none;
        font-size: 0.875rem;
        display: block;
        padding: 0.375rem 0.5rem;
        transition: background-color 0.2s;
      }
      .folder-notes a:hover {
        text-decoration: none;
        background: var(--accent-soft);
        color: var(--text-primary);
      }
      .folder-notes a.active {
        background: var(--accent-soft);
        color: var(--accent-primary);
        font-weight: 600;
        box-shadow: inset 3px 0 0 var(--accent-primary);
      }
      
      /* メインコンテンツ */
      main {
        margin-left: 280px;
        padding: 1rem;
        transition: margin-left 0.3s ease;
      }
      main.expanded {
        margin-left: 0;
      }
      
      /* オーバーレイ */
      .overlay {
        display: none;
        position: fixed;
        top: 61px;
        left: 0;
        right: 0;
        bottom: 0;
        background: var(--overlay-bg);
        z-index: 80;
      }
      .overlay.show {
        display: block;
      }
      
      /* レスポンシブ */
      @media (max-width: 768px) {
        .sidebar {
          transform: translateX(-100%);
          z-index: 90;
        }
        .sidebar.open {
          transform: translateX(0);
        }
        main {
          margin-left: 0;
        }
      }
    `,
    scripts: `
      const allNoteIds = ${JSON.stringify(notes.map(n => n.id)).replace(/</g, '\\u003c')};
      const allNotes = ${JSON.stringify(notes.map(n => ({
        id: n.id,
        title: n.title,
        content: n.content
      }))).replace(/</g, '\\u003c')};
      
      function toggleTheme() {
        const currentTheme = document.documentElement.getAttribute('data-theme');
        const newTheme = currentTheme === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', newTheme);
        localStorage.setItem('theme', newTheme);
      }
      
      function openRandomNote() {
        const randomId = allNoteIds[Math.floor(Math.random() * allNoteIds.length)];
        window.location.href = randomId + '.html';
      }
      
      function toggleSidebar() {
        const sidebar = document.getElementById('sidebar');
        const main = document.getElementById('main');
        const overlay = document.querySelector('.overlay');

        if (window.innerWidth <= 768) {
          sidebar.classList.toggle('open');
          overlay.classList.toggle('show');
          return;
        }

        const root = document.documentElement;
        const willClose = root.getAttribute('data-sidebar') !== 'closed'
          && !sidebar.classList.contains('closed');
        sidebar.classList.toggle('closed', willClose);
        main.classList.toggle('expanded', willClose);
        if (willClose) {
          root.setAttribute('data-sidebar', 'closed');
          localStorage.setItem('sidebar', 'closed');
        } else {
          root.removeAttribute('data-sidebar');
          localStorage.setItem('sidebar', 'open');
        }
      }
      
      function toggleFolder(header) {
        const icon = header.querySelector('.folder-icon');
        const notesList = header.nextElementSibling;
        
        icon.classList.toggle('collapsed');
        notesList.classList.toggle('collapsed');
      }
      
      function handleResize() {
        const sidebar = document.getElementById('sidebar');
        const overlay = document.querySelector('.overlay');
        
        if (window.innerWidth > 768) {
          sidebar.classList.remove('open');
          overlay.classList.remove('show');
        }
      }
      
      function toggleSearch() {
        const modal = document.getElementById('searchModal');
        const input = document.getElementById('searchInput');
        const isOpen = modal.classList.contains('show');
        
        if (isOpen) {
          modal.classList.remove('show');
          input.value = '';
          document.getElementById('searchResults').innerHTML = '';
        } else {
          modal.classList.add('show');
          setTimeout(() => input.focus(), 100);
        }
      }
      
      function closeSearchOnOverlay(event) {
        if (event.target.id === 'searchModal') {
          toggleSearch();
        }
      }
      
      function escapeHtml(text) {
        const div = document.createElement('div');
        div.textContent = text;
        return div.innerHTML;
      }
      
      function highlightText(text, query) {
        if (!query) return escapeHtml(text);
        const escapedText = escapeHtml(text);
        const parts = [];
        let remaining = escapedText;
        let lowerRemaining = remaining.toLowerCase();
        const lowerQuery = query.toLowerCase();
        
        while (true) {
          const index = lowerRemaining.indexOf(lowerQuery);
          if (index === -1) {
            parts.push(remaining);
            break;
          }
          parts.push(remaining.slice(0, index));
          parts.push('<span class="search-result-highlight">' + remaining.slice(index, index + query.length) + '</span>');
          remaining = remaining.slice(index + query.length);
          lowerRemaining = remaining.toLowerCase();
        }
        
        return parts.join('');
      }
      
      function performSearch(query) {
        const resultsDiv = document.getElementById('searchResults');
        
        if (!query.trim()) {
          resultsDiv.innerHTML = '';
          return;
        }
        
        const lowerQuery = query.toLowerCase();
        const results = allNotes
          .filter(note => {
            const titleMatch = note.title.toLowerCase().includes(lowerQuery);
            const contentMatch = note.content.toLowerCase().includes(lowerQuery);
            return titleMatch || contentMatch;
          })
          .map(note => {
            const titleMatch = note.title.toLowerCase().includes(lowerQuery);
            let snippet = note.content;
            
            // 画像を削除
            while (snippet.includes('![')) {
              const start = snippet.indexOf('![');
              const end = snippet.indexOf(')', start);
              if (end === -1) break;
              snippet = snippet.slice(0, start) + snippet.slice(end + 1);
            }
            
            // Wikiリンクをテキストに置換
            while (snippet.includes('[[')) {
              const start = snippet.indexOf('[[');
              const end = snippet.indexOf(']]', start);
              if (end === -1) break;
              const title = snippet.slice(start + 2, end);
              snippet = snippet.slice(0, start) + title + snippet.slice(end + 2);
            }
            
            // 改行や特殊文字をスペースに置換
            snippet = snippet.split('').map(c => {
              if (c === '#' || c.charCodeAt(0) === 10 || c.charCodeAt(0) === 13 || c.charCodeAt(0) === 9) {
                return ' ';
              }
              return c;
            }).join('');
            
            // 連続スペースを1つに
            const words = snippet.split(' ').filter(w => w.length > 0);
            snippet = words.join(' ');
            
            if (!titleMatch) {
              const index = snippet.toLowerCase().indexOf(lowerQuery);
              if (index >= 0) {
                const start = Math.max(0, index - 60);
                const end = Math.min(snippet.length, index + query.length + 60);
                snippet = (start > 0 ? '...' : '') + snippet.slice(start, end) + (end < snippet.length ? '...' : '');
              }
            } else {
              snippet = snippet.slice(0, 120);
            }
            
            return { ...note, snippet };
          })
          .slice(0, 50);
        
        if (results.length === 0) {
          resultsDiv.innerHTML = '<div class="search-no-results">No results found</div>';
          return;
        }
        
        resultsDiv.innerHTML = results.map(result => 
          '<a href="' + result.id + '.html" class="search-result-item">' +
            '<div class="search-result-title">' + highlightText(result.title, query) + '</div>' +
            '<div class="search-result-snippet">' + highlightText(result.snippet, query) + '</div>' +
          '</a>'
        ).join('');
      }
      
      document.addEventListener('DOMContentLoaded', () => {
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
          searchInput.addEventListener('input', (e) => {
            performSearch(e.target.value);
          });
        }
        
        // Ctrl+K or Cmd+K でサーチを開く
        document.addEventListener('keydown', (e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
            e.preventDefault();
            toggleSearch();
          }
          if (e.key === 'Escape') {
            const modal = document.getElementById('searchModal');
            if (modal.classList.contains('show')) {
              toggleSearch();
            }
          }
        });
      });
      
      window.addEventListener('resize', handleResize);
    `
  };
}

// スニペット抽出関数（ノート生成前に定義）
function getSnippet(content) {
  return content
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[\[(.*?)\]\]/g, '$1')
    .replace(/#{1,6}\s/g, '')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\n+/g, ' ')
    .trim()
    .slice(0, 120);
}

// 言及箇所のスニペット（バックリンク／相互リンク用。対象タイトルへの [[リンク]] の前後）
function getMentionSnippet(content, target) {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = content.match(new RegExp(`(.{0,40}\\[\\[${escaped}\\]\\].{0,40})`, 'i'));
  if (!match) return null;
  return match[1]
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[\[(.*?)\]\]/g, '$1')
    .replace(/\n+/g, ' ')
    .trim();
}

// サムネイル抽出（本文の最初の画像）
function getThumbnail(content) {
  const match = content.match(/!\[.*?\]\((.*?)\)/);
  if (match) return match[1];
  for (const line of content.split('\n')) {
    const yt = youtubeIdFromLine(line);
    if (yt) return `https://img.youtube.com/vi/${yt}/mqdefault.jpg`;
  }
  return null;
}

const SITE_URL = 'https://morvra.github.io/rhizoroji/';

// meta description / OGP（本文スニペットとサムネから自動生成）
function metaTags({ title, description, url, image, type }) {
  const desc = (description || '').trim() || 'Rhizoroji';
  const img = image && /^https?:\/\//.test(image) ? image : SITE_URL + 'favicon.svg';
  return `
  <meta name="description" content="${escapeHtml(desc)}">
  <meta property="og:title" content="${escapeHtml(title)}">
  <meta property="og:description" content="${escapeHtml(desc)}">
  <meta property="og:type" content="${type}">
  <meta property="og:url" content="${escapeHtml(url)}">
  <meta property="og:image" content="${escapeHtml(img)}">
  <link rel="alternate" type="application/rss+xml" title="Rhizoroji" href="${SITE_URL}rss.xml">
  <meta property="og:site_name" content="Rhizoroji">
  <meta name="twitter:card" content="summary">`;
}

// ノート生成部分を修正
notes.forEach(note => {
  const relatedNotes = findRelatedNotes(note, notes);
  const common = generateCommonHTML(note.id);
  
  const createdDate = new Date(note.metadata.created).toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).replace(/\//g, '-');
  
  const updatedDate = new Date(note.metadata.updated).toLocaleDateString('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).replace(/\//g, '-');
  
  const html = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(note.title)} - Rhizoroji</title>${metaTags({
    title: note.title + ' - Rhizoroji',
    description: getSnippet(note.content),
    url: SITE_URL + note.id + '.html',
    image: getThumbnail(note.content),
    type: 'article',
  })}
  <link rel="icon" type="image/svg+xml" href="favicon.svg">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=LINE+Seed+JP:wght@400;700;800&display=swap" rel="stylesheet">
  <script>
    (function initTheme() {
      const savedTheme = localStorage.getItem('theme');
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const theme = savedTheme || (prefersDark ? 'dark' : 'light');
      document.documentElement.setAttribute('data-theme', theme);
      if (localStorage.getItem('sidebar') === 'closed') {
        document.documentElement.setAttribute('data-sidebar', 'closed');
      }
    })();
  </script>
  <style>
    ${common.styles}
    
    .article-container {
      max-width: 760px;
      margin: 0 auto;
      padding: 2rem 1rem 3rem;
    }
    a {
      color: var(--link-color);
      text-decoration: underline;
      text-decoration-color: var(--accent-secondary);
      text-underline-offset: 3px;
    }
    a:hover {
      text-decoration-color: var(--accent-primary);
      background: var(--accent-soft);
    }
    .wiki-link {
      color: var(--accent-primary);
      text-decoration: none;
      border-bottom: 1px dashed var(--accent-secondary);
    }
    .wiki-link:hover {
      background: var(--accent-soft);
      border-bottom-style: solid;
    }
    h1 {
      font-size: 1.5rem;
      border-bottom: 2px solid var(--accent-secondary);
      padding-bottom: 0.5rem;
      margin-bottom: 0.5rem;
      color: var(--text-primary);
      line-height: 1.4;
    }
    .content h1::before,
    .content h2::before,
    .content h3::before,
    .content h4::before {
      font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      color: var(--accent-secondary);
      font-weight: 400;
      margin-right: 0.35em;
    }
    .content p {
      margin: 0 0 1em;
    }
    .content p.lead-in {
      margin-bottom: 0.25em;
    }
    .content p.lead-in + ul,
    .content p.lead-in + ol,
    .content p.lead-in + img {
      margin-top: 0;
    }
    /* Headings and lists get a uniform 1rem above and below. The lead-in
       rules above still win for a caption-like paragraph directly above a
       list/image, so that pair stays tight. */
    .content h1,
    .content h2,
    .content h3,
    .content h4,
    .content h5,
    .content h6 {
      margin: 1rem 0;
    }
    .content ul,
    .content ol {
      margin: 1rem 0;
    }
    .content ul ul,
    .content ol ol,
    .content ul ol,
    .content ol ul {
      margin: 0.25rem 0;
    }
    .content h1::before { content: "#"; }
    .content h2::before { content: "##"; }
    .content h3::before { content: "###"; }
    .content h4::before { content: "####"; }
    .meta {
      display: flex;
      gap: 1.5rem;
      color: var(--text-secondary);
      font-size: 0.875rem;
      margin-bottom: 1.75rem;
    }
    .meta-item {
      display: flex;
      align-items: center;
      gap: 0.2rem;
    }
    .meta-item svg {
      width: 16px;
      height: 16px;
      opacity: 0.7;
      margin-top: 2px;
    }
    h2 {
      margin: 1.75rem 0 0.5rem;
      color: var(--text-primary);
      line-height: 1.45;
    }
    h3 {
      margin: 1.4rem 0 0.4rem;
      color: var(--text-primary);
      line-height: 1.45;
    }
    h4, h5, h6 {
      margin: 1.1rem 0 0.35rem;
      color: var(--text-primary);
      line-height: 1.45;
    }
    blockquote {
      border-left: 3px solid var(--accent-secondary);
      margin: 0.75rem 0;
      color: var(--text-secondary);
      padding: 0.25rem 1rem;
    }
    code {
      background: var(--bg-tertiary);
      padding: 0.2rem 0.4rem;
      border-radius: 4px;
      font-family: 'Courier New', monospace;
      font-size: 0.9em;
      color: var(--text-primary);
    }
    pre {
      background: var(--code-bg);
      color: var(--code-text);
      padding: 1rem;
      border-radius: 0;
      overflow-x: auto;
      margin: 0.75rem 0;
    }
    pre code {
      background: none;
      color: inherit;
      padding: 0;
    }
    img {
      display: block;
      max-width: 100%;
      height: auto;
      border-radius: 4px;
      margin: 0.5rem 0;
    }
    .img-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      line-height: 0;
      margin: 0.5rem 0;
    }
    .img-row img {
      height: 240px;
      width: auto;
      max-width: 100%;
      object-fit: contain;
      border-radius: 8px;
      border: 1px solid var(--border-primary);
      margin: 0;
    }
    table {
      border-collapse: collapse;
      width: 100%;
      margin: 0.75rem 0;
    }
    th, td {
      border: 1px solid var(--border-primary);
      padding: 0.5rem 1rem;
      text-align: left;
    }
    th {
      background: var(--bg-tertiary);
      font-weight: 600;
      color: var(--text-primary);
    }
    td {
      color: var(--text-primary);
    }
    ul, ol {
      margin: 0.4rem 0;
      padding-left: 1.6rem;
    }
    .content ul:not(.task-list) {
      list-style: none;
      padding-left: 1.2rem;
    }
    .content ul:not(.task-list) > li {
      position: relative;
    }
    .content ul:not(.task-list) > li::before {
      content: "-";
      position: absolute;
      left: -1.2rem;
      font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      color: var(--accent-primary);
      font-weight: 700;
    }
    .content ol > li::marker {
      color: var(--accent-primary);
      font-weight: 600;
    }
    ul ul, ol ol, ul ol, ol ul {
      margin: 0.25rem 0;
    }
    .task-list {
      list-style: none;
      padding-left: 0;
    }
    .task-list li {
      margin: 0.25rem 0;
      display: flex;
      align-items: flex-start;
      gap: 0.5rem;
    }
    .task-icon {
      flex-shrink: 0;
      margin-top: 0.25rem;
    }
    .task-list li.done {
      color: var(--text-tertiary);
    }
    hr {
      border: none;
      border-top: 1px solid var(--border-primary);
      margin: 1.5rem 0;
    }
    .related {
      margin-top: 2.5rem;
      padding-top: 1.25rem;
      border-top: 1px solid var(--border-primary);
    }
    .related h2 {
      font-size: 1rem;
      color: var(--text-secondary);
      margin-top: 0;
      margin-bottom: 0.75rem;
    }
    .related-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(160px, 1fr));
      gap: 0.625rem;
      margin-bottom: 1.5rem;
    }
    .related-card {
      position: relative;
      display: flex;
      flex-direction: column;
      aspect-ratio: 1 / 1;
      overflow: hidden;
      background: var(--bg-secondary);
      border: 1px solid var(--border-primary);
      border-radius: 2px;
      padding: 0;
      transition: border-color 0.2s, background-color 0.2s;
      text-decoration: none;
    }
    .related-card:hover {
      background: var(--bg-secondary);
      border-color: var(--accent-primary);
      text-decoration: none;
    }
    .related-card-title {
      font-weight: 600;
      font-size: 0.8125rem;
      line-height: 1.4;
      color: var(--text-primary);
      display: block;
      margin-bottom: 0.3rem;
      text-decoration: none;
      overflow-wrap: anywhere;
      word-break: break-word;
    }
    .related-card:hover .related-card-title {
      color: var(--accent-primary);
    }
    .related-card-snippet {
      font-size: 0.72rem;
      color: var(--text-secondary);
      line-height: 1.45;
      display: -webkit-box;
      -webkit-line-clamp: 5;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .related-card-text {
      flex: 1;
      min-width: 0;
      padding: 8px 8px 12px;
      overflow: hidden;
    }
    .related-card-text.has-direction {
      padding-bottom: 1rem;
    }
    .related-card-thumbnail {
      margin: auto 0 0;
      width: 100%;
      aspect-ratio: 16 / 9;
      object-fit: cover;
      flex-shrink: 0;
    }
    .related-card.has-thumbnail .related-card-snippet {
      display: none;
    }
    .related-card-title {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .related-card.has-thumbnail .related-card-title {
      -webkit-line-clamp: 2;
    }
    .related-direction {
      position: absolute;
      left: 0.45rem;
      bottom: 0.4rem;
      color: var(--text-secondary);
      background: var(--bg-secondary);
      border-radius: 999px;
      padding: 2px;
      line-height: 0;
      box-shadow: 0 1px 3px rgba(0,0,0,0.15);
    }
    @media (max-width: 768px) {
      .related-grid {
        grid-template-columns: 1fr 1fr;
      }
    }
    .hub-section {
      margin-bottom: 1.5rem;
    }
    .related-more {
      margin-top: 0.5rem;
    }
    .related-more summary {
      font-size: 0.75rem;
      color: var(--text-tertiary);
      cursor: pointer;
      text-decoration: underline;
    }
    .related-more .related-grid {
      margin-top: 0.625rem;
    }
    .hub-title {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      font-size: 0.875rem;
      font-weight: 600;
      color: var(--text-secondary);
      margin-bottom: 0.25rem;
    }
    .hub-title svg {
      opacity: 0.5;
    }
    .hub-title a {
      color: var(--accent-primary);
      text-decoration: none;
    }
    .hub-title a:hover {
      text-decoration: underline;
    }
  </style>
</head>
<body>
  ${common.header}
  ${common.sidebar}
  
  <main id="main">
    <div class="article-container">
      <h1>${note.title}</h1>
      <div class="meta">
        <div class="meta-item">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor">
            <rect x="3" y="4" width="10" height="9" rx="1" stroke-width="1.5"/>
            <path d="M5 4V2.5M11 4V2.5M3 7H13" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span>${createdDate}</span>
        </div>
        <div class="meta-item">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor">
            <path d="M8 14A6 6 0 108 2a6 6 0 000 12z" stroke-width="1.5"/>
            <path d="M8 5v3l2 2" stroke-width="1.5" stroke-linecap="round"/>
          </svg>
          <span>${updatedDate}</span>
        </div>
      </div>
      <div class="content">
        ${renderMarkdownToHTML(note.content, notes)}
      </div>
      
      ${(() => {
        const hasRelated = relatedNotes.outgoing.length > 0 || 
                          relatedNotes.backlinks.length > 0 || 
                          relatedNotes.twoHop.size > 0;
        
        if (!hasRelated) return '';
        
        const backlinkIds = new Set(relatedNotes.backlinks.map(n => n.id));
        const outgoingIds = new Set(relatedNotes.outgoing.map(n => n.id));
        const directRefs = [...relatedNotes.outgoing, ...relatedNotes.backlinks]
          .filter((n, i, self) => i === self.findIndex(s2 => s2.title === n.title))
          .map(n => ({
            note: n,
            direction: outgoingIds.has(n.id) && backlinkIds.has(n.id) ? 'mutual'
              : backlinkIds.has(n.id) ? 'in' : 'out',
          }));
        const directionIcon = (direction) => direction === 'in'
          ? '<span class="related-direction" title="Backlink"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 7 7 17"/><path d="M16 17H7V8"/></svg></span>'
          : direction === 'mutual'
          ? '<span class="related-direction" title="Mutual link"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 7-4 4 4 4"/><path d="M4 11h16"/><path d="m16 21 4-4-4-4"/><path d="M20 17H4"/></svg></span>'
          : '';

        const directCard = ({ note: n, direction }) => `
                <a href="${n.id}.html" class="related-card${getThumbnail(n.content) ? ' has-thumbnail' : ' '}">
                  <div class="related-card-text${direction !== 'out' ? ' has-direction' : ''}">
                    <div class="related-card-title">${escapeHtml(n.title)}</div>
                    <div class="related-card-snippet">${escapeHtml(
                      (direction !== 'out' ? getMentionSnippet(n.content, note.title) : null) || getSnippet(n.content)
                    )}</div>
                  </div>
                  ${getThumbnail(n.content) ? `<img class="related-card-thumbnail" src="${escapeHtml(getThumbnail(n.content))}" alt="" loading="lazy">` : ''}
                  ${directionIcon(direction)}
                </a>
              `;
        const hubCard = (n) => `
                    <a href="${n.id}.html" class="related-card${getThumbnail(n.content) ? ' has-thumbnail' : ' '}">
                      <div class="related-card-text">
                        <div class="related-card-title">${escapeHtml(n.title)}</div>
                        <div class="related-card-snippet">${escapeHtml(getSnippet(n.content))}</div>
                      </div>
                      ${getThumbnail(n.content) ? `<img class="related-card-thumbnail" src="${escapeHtml(getThumbnail(n.content))}" alt="" loading="lazy">` : ''}
                    </a>
                  `;
        const RELATED_LIMIT = 12;
        return `
        <div class="related">
          ${directRefs.length > 0 ? `
            <h2>Direct References (${directRefs.length})</h2>
            <div class="related-grid">
              ${directRefs.map(directCard).join('')}
            </div>
          ` : ''}
          
          ${relatedNotes.twoHop.size > 0 ? `
            <h2>Related via...</h2>
            ${Array.from(relatedNotes.twoHop.entries()).map(([hub, connections]) => `
              <div class="hub-section">
                <div class="hub-title">
                  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M8 3v10M3 8h10M5 5l6 6M11 5l-6 6"/>
                  </svg>
                  ${hub.id ? `<a href="${hub.id}.html">${escapeHtml(hub.title)}</a>` : `<span>${escapeHtml(hub.title)}</span>`}
                </div>
                <div class="related-grid">
                  ${connections.slice(0, RELATED_LIMIT).map(hubCard).join('')}
                </div>
                ${connections.length > RELATED_LIMIT ? `
                <details class="related-more">
                  <summary>すべて表示（あと${connections.length - RELATED_LIMIT}件）</summary>
                  <div class="related-grid">
                    ${connections.slice(RELATED_LIMIT).map(hubCard).join('')}
                  </div>
                </details>` : ''}
              </div>
            `).join('')}
          ` : ''}
        </div>
        `;
      })()}
    </div>
  </main>
  
  <script>
    ${common.scripts}
  </script>
</body>
</html>`;
  
  fs.writeFileSync(`public/${note.id}.html`, html);
});
  
  // Rhizorojiフォルダの Top ノートがトップページのコンテンツ
  const topNote = notes.find(n => n.folderName === 'Rhizoroji' && n.title === 'Top') || null;
  // ページ一覧は作成日の新しい順（Top自体は除く）
  const sortedNotes = notes
    .filter(n => !topNote || n.id !== topNote.id)
    .sort((a, b) => (b.metadata?.created || 0) - (a.metadata?.created || 0));

  // RSS: newest notes first, snippet as description.
  const rssItems = sortedNotes.slice(0, 50).map(n => `    <item>
      <title>${escapeHtml(n.title)}</title>
      <link>${SITE_URL}${n.id}.html</link>
      <guid isPermaLink="true">${SITE_URL}${n.id}.html</guid>
      <pubDate>${new Date(n.metadata?.created || 0).toUTCString()}</pubDate>
      <description>${escapeHtml(getSnippet(n.content))}</description>
      <content:encoded><![CDATA[${renderMarkdownToHTML(n.content, notes).replaceAll(']]>', ']]]]><![CDATA[>')}]]></content:encoded>
    </item>`).join('\n');
  fs.writeFileSync('public/rss.xml', `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Rhizoroji</title>
    <link>${SITE_URL}</link>
    <description>${escapeHtml(topNote ? getSnippet(topNote.content) : 'Rhizoroji')}</description>
    <language>ja</language>
${rssItems}
  </channel>
</rss>
`);

  const { folders: folderList, rootNotes } = buildFolderStructure(notes);

  // トップページ用の共通部品を取得
  const commonIndex = generateCommonHTML(null);

  const indexHtml = `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Rhizoroji</title>${metaTags({
    title: 'Rhizoroji',
    description: topNote ? getSnippet(topNote.content) : '',
    url: SITE_URL,
    image: topNote ? getThumbnail(topNote.content) : null,
    type: 'website',
  })}
  <link rel="icon" type="image/svg+xml" href="favicon.svg">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=LINE+Seed+JP:wght@400;700;800&display=swap" rel="stylesheet">
  <script>
    (function initTheme() {
      const savedTheme = localStorage.getItem('theme');
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const theme = savedTheme || (prefersDark ? 'dark' : 'light');
      document.documentElement.setAttribute('data-theme', theme);
      if (localStorage.getItem('sidebar') === 'closed') {
        document.documentElement.setAttribute('data-sidebar', 'closed');
      }
    })();
  </script>
  <style>
    ${commonIndex.styles}
    
    /* Topノートのコンテンツ */
    .top-content {
      max-width: 760px;
      margin-bottom: 2.5rem;
      line-height: 1.75;
    }
    .top-content p { margin: 0 0 1em; }
    .top-content a {
      color: var(--link-color);
      text-decoration: underline;
      text-decoration-color: var(--accent-secondary);
      text-underline-offset: 3px;
    }
    .top-content a:hover {
      text-decoration-color: var(--accent-primary);
      background: var(--accent-soft);
    }
    .top-content .wiki-link {
      color: var(--accent-primary);
      text-decoration: none;
      border-bottom: 1px dashed var(--accent-secondary);
    }
    .top-content .wiki-link:hover {
      background: var(--accent-soft);
      border-bottom-style: solid;
    }
    .top-content ul:not(.task-list) {
      list-style: none;
      padding-left: 0;
    }
    .top-content ul:not(.task-list) > li::before {
      content: "- ";
      font-family: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
      color: var(--accent-secondary);
    }
    .top-content img { max-width: 100%; }
    .card-date {
      position: absolute;
      left: 8px;
      bottom: 8px;
      z-index: 2;
      font-size: 0.75rem;
      color: var(--text-tertiary);
      background: var(--bg-secondary);
      padding: 2px 6px;
      border-radius: 2px;
    }
    .card.no-thumbnail .card-body { padding-bottom: 32px; }
    /* ページタイトル */
    .page-header {
      margin-bottom: 2rem;
    }
    .page-header p {
      color: var(--text-secondary);
    }
    
    /* カードグリッド */
    .cards-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
      gap: 1.5rem;
    }
    .card {
      background: var(--bg-secondary);
      border: 1px solid var(--border-primary);
      border-radius: 2px;
      overflow: hidden;
      transition: border-color 0.2s;
      display: flex;
      flex-direction: column;
      aspect-ratio: 1 / 1;
      text-decoration: none;
      position: relative;
    }
    .card:hover {
      border-color: var(--accent-primary);
    }
    .card-thumbnail {
      width: 100%;
      aspect-ratio: 16 / 9;
      margin-top: auto;
      background: var(--bg-tertiary);
      flex-shrink: 0;
      overflow: hidden;
    }
    .card-thumbnail img {
      width: 100%;
      height: 100%;
      margin: 0;
      object-fit: cover;
      opacity: 0.9;
      transition: opacity 0.2s;
    }
    .card:hover .card-thumbnail img {
      opacity: 1;
    }
    .card-body {
      padding: 8px 8px 12px;
      display: flex;
      flex-direction: column;
      flex: 1;
      min-height: 0;
      overflow: hidden;
    }
    .card-title {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--text-primary);
      margin-bottom: 0.5rem;
      overflow: hidden;
      text-overflow: ellipsis;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      line-height: 1.4;
      flex-shrink: 0;
      transition: color 0.2s;
      text-decoration: none;
      word-break: break-word;
    }
    .card:hover .card-title {
      color: var(--accent-primary);
    }
    .card-snippet {
      font-size: 0.8125rem;
      color: var(--text-secondary);
      line-height: 1.5;
      overflow: hidden;
      text-overflow: ellipsis;
      display: -webkit-box;
      -webkit-line-clamp: 5;
      -webkit-box-orient: vertical;
      text-decoration: none;
      word-break: break-word;
    }
    .card.has-thumbnail .card-snippet {
      -webkit-line-clamp: 2;
    }

    
    /* レスポンシブ（カードグリッド） */
    @media (max-width: 768px) {
      .cards-grid {
        grid-template-columns: 1fr 1fr;
        gap: 0.5rem;
      }

    }
  </style>
</head>
<body>
  ${commonIndex.header}
  ${commonIndex.sidebar}

  <main id="main">
    ${topNote ? `<div class="top-content content">${renderMarkdownToHTML(topNote.content, notes)}</div>` : ''}
    <div class="page-header">
      <p>${sortedNotes.length} notes published</p>
    </div>
    
    <div class="cards-grid">
      ${sortedNotes.map(note => {
        const thumbnail = getThumbnail(note.content);
        const snippet = getSnippet(note.content);
        
        return `
          <a href="${note.id}.html" class="card ${thumbnail ? 'has-thumbnail' : 'no-thumbnail'}">
            <div class="card-body">
              <div class="card-title">${note.title}</div>
              ${thumbnail ? '' : `<div class="card-snippet">${snippet || '<em style="opacity: 0.5;">No content</em>'}</div>`}
              <div class="card-date">${new Date(note.metadata?.created || 0).toLocaleDateString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '-')}</div>
            </div>
            ${thumbnail ? `
              <div class="card-thumbnail">
                <img src="${thumbnail}" alt="${note.title}" loading="lazy">
              </div>
            ` : ''}
          </a>
        `;
      }).join('')}
    </div>
  </main>

  <script>
    ${commonIndex.scripts}
  </script>
</body>
</html>`;

  fs.writeFileSync('public/index.html', indexHtml);
  console.log(`✅ Built ${notes.length} pages`);
}

buildSite();
