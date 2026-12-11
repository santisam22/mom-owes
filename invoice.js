// Builds the invoice as a real PDF (crisp text + receipt photos) with no libraries.
// makeInvoicePdf(data) -> Promise<Blob>
(() => {
  const W = 612, H = 792, M = 50; // US Letter, in points

  // Helvetica / Helvetica-Bold character widths (ASCII 32–126), for measuring and right-aligning text.
  const widths = (head, punct, upper, mid, lower, tail) =>
    [...head, ...Array(10).fill(556), ...punct, ...upper, ...mid, ...lower, ...tail];
  const HELV = widths(
    [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278],
    [278,278,584,584,584,556,1015],
    [667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611],
    [278,278,278,469,556,333],
    [556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500],
    [334,260,334,584]);
  const HELVB = widths(
    [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278],
    [333,333,584,584,584,611,975],
    [722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611],
    [333,278,333,584,556,333],
    [556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500],
    [389,280,389,584]);

  // Convert to the PDF's WinAnsi encoding; characters it can't show (like emoji) are dropped.
  const SPECIAL = { '–':'\x96', '—':'\x97', '•':'\x95', '’':'\x92', '‘':'\x91', '“':'\x93', '”':'\x94', '€':'\x80', '…':'\x85' };
  function enc(s) {
    let out = '';
    for (const ch of String(s)) {
      const c = SPECIAL[ch] ?? ch, code = c.charCodeAt(0);
      if (c.length === 1 && code >= 32 && code <= 255) out += c;
      else if (/\s/.test(ch)) out += ' ';
    }
    return out;
  }
  function width(s, bold, size) {
    const t = bold ? HELVB : HELV;
    let w = 0;
    for (const ch of enc(s)) { const c = ch.charCodeAt(0); w += (c >= 32 && c <= 126) ? t[c - 32] : 556; }
    return w * size / 1000;
  }
  function fit(s, bold, size, max) {
    s = enc(s);
    if (width(s, bold, size) <= max) return s;
    while (s && width(s + '...', bold, size) > max) s = s.slice(0, -1);
    return s.trimEnd() + '...';
  }
  const pdfText = s => enc(s).replace(/[\\()]/g, '\\$&');
  const n = v => (Math.round(v * 100) / 100).toString();

  // Turn any image blob into JPEG bytes (PDFs can embed JPEG directly).
  async function toJpeg(blob) {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    const g = c.getContext('2d');
    g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(bmp, 0, 0, c.width, c.height);
    const jpg = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
    return { bytes: new Uint8Array(await jpg.arrayBuffer()), w: c.width, h: c.height };
  }

  class Doc {
    constructor() { this.pages = []; this.images = []; this.newPage(); }
    newPage() { this.page = { ops: [], imgs: new Set() }; this.pages.push(this.page); this.y = H - M; }
    text(x, y, s, { size = 10, bold = false, color = [0.09, 0.09, 0.11], align = 'left' } = {}) {
      if (align === 'right') x -= width(s, bold, size);
      this.page.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color.join(' ')} rg ${n(x)} ${n(y)} Td (${pdfText(s)}) Tj ET`);
    }
    line(x1, y1, x2, y2, gray = 0.85, w = 0.75) {
      this.page.ops.push(`${gray} G ${w} w ${n(x1)} ${n(y1)} m ${n(x2)} ${n(y2)} l S`);
    }
    rect(x, y, w, h, color) { this.page.ops.push(`${color.join(' ')} rg ${n(x)} ${n(y)} ${n(w)} ${n(h)} re f`); }
    image(img, x, y, w, h) {
      let i = this.images.indexOf(img);
      if (i < 0) { this.images.push(img); i = this.images.length - 1; }
      this.page.imgs.add(i);
      this.page.ops.push(`q ${n(w)} 0 0 ${n(h)} ${n(x)} ${n(y)} cm /Im${i} Do Q`);
    }
    // Adds "Page X of Y" footers and writes the PDF file bytes.
    build(footerLeft) {
      const total = this.pages.length;
      this.pages.forEach((p, i) => {
        this.page = p;
        this.text(M, 28, footerLeft, { size: 8, color: [0.5, 0.5, 0.55] });
        this.text(W - M, 28, `Page ${i + 1} of ${total}`, { size: 8, color: [0.5, 0.5, 0.55], align: 'right' });
      });

      const parts = []; let len = 0; const offsets = [];
      const put = x => {
        const b = typeof x === 'string' ? Uint8Array.from(x, c => c.charCodeAt(0) & 255) : x;
        parts.push(b); len += b.length;
      };
      const obj = (id, body, stream) => {
        offsets[id] = len;
        if (stream) { put(`${id} 0 obj\n${body}\nstream\n`); put(stream); put('\nendstream\nendobj\n'); }
        else put(`${id} 0 obj\n${body}\nendobj\n`);
      };

      const imgBase = 5, pageBase = imgBase + this.images.length;
      const pageIds = this.pages.map((_, i) => pageBase + i * 2);
      put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
      obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
      obj(2, `<< /Type /Pages /Count ${this.pages.length} /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] >>`);
      obj(3, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
      obj(4, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
      this.images.forEach((img, i) => obj(imgBase + i,
        `<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>`,
        img.bytes));
      this.pages.forEach((p, i) => {
        const content = p.ops.join('\n');
        const xobjs = [...p.imgs].map(k => `/Im${k} ${imgBase + k} 0 R`).join(' ');
        obj(pageIds[i], `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xobjs ? ` /XObject << ${xobjs} >>` : ''} >> /Contents ${pageIds[i] + 1} 0 R >>`);
        obj(pageIds[i] + 1, `<< /Length ${content.length} >>`, Uint8Array.from(content, c => c.charCodeAt(0) & 255));
      });
      const size = pageBase + this.pages.length * 2;
      const xref = len;
      put(`xref\n0 ${size}\n0000000000 65535 f \n`);
      for (let id = 1; id < size; id++) put(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
      put(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
      return new Blob(parts, { type: 'application/pdf' });
    }
  }

  const GREEN = [0.07, 0.5, 0.36], MUTED = [0.42, 0.45, 0.5], LIGHT = [0.95, 0.96, 0.97];

  window.makeInvoicePdf = async function (d) {
    // d: { number, date, from, to, payNote, rows:[{date, desc, cat, amount, owed}],
    //      totals:{ subtotal, paid, due }, receipts:[{ caption, blob }], scanNotes:[string], fmt }
    const doc = new Doc();
    const R = W - M; // right edge

    // Header
    doc.text(M, H - 70, 'INVOICE', { size: 28, bold: true, color: GREEN });
    doc.text(R, H - 56, 'Invoice #', { size: 9, color: MUTED, align: 'right' });
    doc.text(R, H - 70, d.number, { size: 12, bold: true, align: 'right' });
    doc.text(R, H - 88, 'Date', { size: 9, color: MUTED, align: 'right' });
    doc.text(R, H - 101, d.date, { size: 11, align: 'right' });

    // From / Bill to
    let y = H - 145;
    doc.text(M, y, 'FROM', { size: 8, bold: true, color: MUTED });
    doc.text(M + 230, y, 'BILL TO', { size: 8, bold: true, color: MUTED });
    doc.text(M, y - 16, d.from || ' ', { size: 12, bold: true });
    doc.text(M + 230, y - 16, d.to || ' ', { size: 12, bold: true });

    // Table
    const col = { date: M + 8, desc: M + 82, cat: M + 300, amt: R - 92, owed: R - 8 };
    const header = () => {
      doc.rect(M, doc.y - 6, R - M, 22, LIGHT);
      const o = { size: 8, bold: true, color: MUTED };
      doc.text(col.date, doc.y + 2, 'DATE', o);
      doc.text(col.desc, doc.y + 2, 'DESCRIPTION', o);
      doc.text(col.cat, doc.y + 2, 'CATEGORY', o);
      doc.text(col.amt, doc.y + 2, 'AMOUNT', { ...o, align: 'right' });
      doc.text(col.owed, doc.y + 2, 'STILL OWED', { ...o, align: 'right' });
      doc.y -= 26;
    };
    doc.y = y - 60;
    header();
    for (const r of d.rows) {
      if (doc.y < M + 40) { doc.newPage(); header(); }
      doc.text(col.date, doc.y, r.date, { size: 10 });
      doc.text(col.desc, doc.y, fit(r.desc, false, 10, col.cat - col.desc - 12), { size: 10 });
      doc.text(col.cat, doc.y, fit(r.cat, false, 10, col.amt - col.cat - 60), { size: 10, color: MUTED });
      doc.text(col.amt, doc.y, d.fmt(r.amount), { size: 10, align: 'right', color: r.owed < r.amount ? MUTED : undefined });
      doc.text(col.owed, doc.y, d.fmt(r.owed), { size: 10, align: 'right', bold: true });
      doc.line(M, doc.y - 8, R, doc.y - 8, 0.9);
      doc.y -= 24;
    }

    // Totals
    if (doc.y < M + 130) doc.newPage();
    doc.y -= 6;
    const tl = R - 200;
    const totalRow = (label, value, opts = {}) => {
      doc.text(tl, doc.y, label, { size: 10, color: MUTED, ...opts });
      doc.text(col.owed, doc.y, value, { size: 10, align: 'right', ...opts });
      doc.y -= 18;
    };
    totalRow('Subtotal', d.fmt(d.totals.subtotal));
    if (d.totals.paid > 0) totalRow('Already paid back', '-' + d.fmt(d.totals.paid));
    doc.y -= 12;
    doc.rect(tl - 10, doc.y - 10, R - tl + 10, 30, GREEN);
    doc.text(tl, doc.y, 'Balance due', { size: 12, bold: true, color: [1, 1, 1] });
    doc.text(col.owed, doc.y, d.fmt(d.totals.due), { size: 14, bold: true, color: [1, 1, 1], align: 'right' });
    doc.y -= 50;

    // Notes
    const notes = [];
    if (d.payNote) notes.push(['Payment', d.payNote]);
    if (d.receipts.length) notes.push(['Receipts', `${d.receipts.length} photo${d.receipts.length > 1 ? 's' : ''} attached on the following page${d.receipts.length > 2 ? 's' : ''}.`]);
    for (const s of d.scanNotes) notes.push(['Scan', s]);
    for (const [label, val] of notes) {
      if (doc.y < M + 30) doc.newPage();
      doc.text(M, doc.y, label.toUpperCase(), { size: 8, bold: true, color: MUTED });
      doc.text(M + 70, doc.y, fit(val, false, 10, R - M - 70), { size: 10 });
      doc.y -= 18;
    }
    if (!d.payNote) { doc.y -= 6; doc.text(M, doc.y, 'Thank you!', { size: 10, color: MUTED }); }

    // Receipt pages: two photos per page
    const boxH = (H - 2 * M - 40) / 2;
    for (let i = 0; i < d.receipts.length; i++) {
      if (i % 2 === 0) {
        doc.newPage();
        doc.text(M, H - M - 10, `Receipts  -  Invoice ${d.number}`, { size: 9, bold: true, color: MUTED });
      }
      const top = H - M - 30 - (i % 2) * (boxH + 10);
      const rc = d.receipts[i];
      doc.text(M, top - 12, fit(rc.caption, true, 10, R - M), { size: 10, bold: true });
      try {
        const img = await toJpeg(rc.blob);
        const maxW = R - M, maxH = boxH - 30;
        const k = Math.min(maxW / img.w, maxH / img.h);
        const w = img.w * k, h = img.h * k;
        doc.image(img, M + (maxW - w) / 2, top - 22 - h, w, h);
      } catch {
        doc.text(M, top - 34, '(This photo could not be added.)', { size: 10, color: MUTED });
      }
    }

    return doc.build(`Invoice ${d.number}  -  ${d.from ? enc(d.from) + '  -  ' : ''}${d.date}`);
  };
})();
