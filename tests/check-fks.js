const db = require('better-sqlite3')('./data/rapiddl.db');
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
tables.forEach(t => {
  const fks = db.pragma(`foreign_key_list(${t.name})`);
  if (fks.length) {
    fks.forEach(fk => {
      const cascade = fk.on_delete === 'CASCADE' ? '✓ CASCADE' : '✕ NO CASCADE';
      console.log(`${t.name}.${fk.from} → ${fk.table}.${fk.to}  [${cascade}]`);
    });
  }
});
