// 日誌の持ち主を名前から決める。1人だけに一致する時だけ番号を返し、推測はしない
export function staffIdFinder(users){
  const byName = new Map();
  for (const u of users) byName.set(u.name, byName.has(u.name) ? null : u.id);
  return name => byName.get(name) || null;
}
