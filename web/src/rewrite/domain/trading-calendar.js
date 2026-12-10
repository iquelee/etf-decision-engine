import { readFileSync } from 'node:fs';

export default JSON.parse(
  readFileSync(new URL('../../../../src/common/data/cn-trading-calendar.v1.json', import.meta.url), 'utf8')
);
