export function coreFetchLogRows(rows) {
  if (!Array.isArray(rows)) return rows;
  return rows.filter((row) => row && !/gen[-_ ]*[12](?!\d)|ml[-_]shadow/i.test(
    [row.source, row.task_name].join(' ')
  ));
}
