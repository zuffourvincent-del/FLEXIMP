(() => {
  'use strict';
  const maxOrders=5000, maxSheetBytes=8*1024*1024, maxBackupBytes=20*1024*1024;

  function spreadsheet(file) {
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) throw Error('Choose an .xlsx, .xls, or .csv file.');
    if (!file.size || file.size > maxSheetBytes) throw Error('Spreadsheet must be smaller than 8 MB.');
  }
  function backup(file) {
    if (!file.size || file.size > maxBackupBytes) throw Error('Backup must be smaller than 20 MB.');
  }

  // Preflight the archive directory before handing an .xlsx to the parser.
  // Ordinary .csv and .xls files are not zip archives and skip this check.
  function checkZip(bytes, isXlsx) {
    const view=new DataView(bytes);
    if (view.byteLength < 4 || view.getUint32(0,true)!==0x04034b50) {
      if (isXlsx) throw Error('This file is not a valid .xlsx workbook.');
      return;
    }
    const u16=i=>view.getUint16(i,true), u32=i=>view.getUint32(i,true);
    const invalid=()=>{throw Error('This workbook archive is damaged or unsupported.')};
    let footer=-1;
    for(let i=view.byteLength-22;i>=Math.max(0,view.byteLength-65557);i--) {
      if(u32(i)===0x06054b50 && i+22+u16(i+20)===view.byteLength) {footer=i;break;}
    }
    if(footer<0 || u16(footer+4)!==0 || u16(footer+6)!==0 || u16(footer+8)!==u16(footer+10)) invalid();
    const count=u16(footer+10), extent=u32(footer+12), begin=u32(footer+16);
    if(count<1 || count>2048 || begin+extent!==footer) invalid();
    let cursor=begin, total=0;
    for(let i=0;i<count;i++){
      if(cursor+46>footer || u32(cursor)!==0x02014b50) invalid();
      const flags=u16(cursor+8), packed=u32(cursor+20), unpacked=u32(cursor+24), offset=u32(cursor+42);
      if((flags&1)!==0 || offset+30>begin || u32(offset)!==0x04034b50) invalid();
      const start=offset+30+u16(offset+26)+u16(offset+28);
      if(start+packed>begin) invalid();
      total+=unpacked;
      if(total>40*1024*1024) throw Error('Workbook data expands beyond 40 MB. Split it into smaller files.');
      cursor+=46+u16(cursor+28)+u16(cursor+30)+u16(cursor+32);
    }
    if(cursor!==footer) invalid();
  }

  function readSheet(XLSX, bytes, file) {
    checkZip(bytes,/\.xlsx$/i.test(file.name));
    const options={type:'array',raw:true,sheetRows:maxOrders+2,cellFormula:false,cellHTML:false};
    const wb=XLSX.read(bytes,options);
    const sheet=wb.Sheets[wb.SheetNames[0]];
    if(!sheet || !sheet['!ref']) throw Error('No order rows were found.');
    const range=XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref']);
    if(range.e.r-range.s.r>maxOrders || range.e.c-range.s.c>=80) throw Error('Use at most 5,000 order rows and 80 columns.');
    return {wb,rows:XLSX.utils.sheet_to_json(sheet,{defval:''})};
  }

  function confirmImport(existing,incoming) {
    if(existing.length+incoming.length > maxOrders) throw Error('Import would put the tracker over 5,000 orders.');
    if(incoming.some(o=> !o.ypo || o.ypo.length>128 || !o.supplier || o.supplier.length>256))
      throw Error('Every imported row needs a YPO and supplier.');
    const key=o=>JSON.stringify([o.ypo,o.focus,o.supplier].map(v=>String(v??'').trim().toLowerCase()));
    const seen=new Set(existing.map(key));
    let repeated=0;
    for(const o of incoming){const k=key(o);if(seen.has(k))repeated++;seen.add(k);}
    return window.confirm('Import '+incoming.length+' new order row(s)? Existing rows will not be replaced.'+
      (repeated ? '\n\n'+repeated+' row(s) match an existing or repeated YPO, FOCUS and supplier. Continue only if these duplicates are intended.' : ''));
  }

  // CSV opens in Excel as executable formulas unless untrusted strings are
  // kept as text. Typed numeric values remain numeric (including negatives).
  function csvField(value) {
    let s=String(value??'');
    if(typeof value==='string' && /^[\s\u0000-\u001f\u007f\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r\n]/u.test(s)) s="'"+s;
    return '"'+s.replaceAll('"','""')+'"';
  }
  window.YDT_SAFETY={spreadsheet,backup,readSheet,confirmImport,csvField};
})();
