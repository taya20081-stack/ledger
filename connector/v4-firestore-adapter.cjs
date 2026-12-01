'use strict';

const database = 'projects/money-app-54e0d/databases/(default)';
const endpoint = 'https://firestore.googleapis.com/v1/' + database + '/documents';
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const validMonth = value => typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
const records = doc => Object.fromEntries(
  Object.entries(doc?.fields?.r?.mapValue?.fields ?? {}).map(([id, value]) => [id, value.stringValue])
);

function createRestStore({owner, idToken, fetch: request = globalThis.fetch}) {
  if (!safeId(owner) || typeof idToken !== 'string' || !idToken) throw new Error('Invalid owner binding');
  const root = 'users/' + owner;
  const name = path => database + '/documents/' + root + '/' + path;
  const monthPath = month => {
    if (!validMonth(month)) throw new Error('Invalid month');
    return 'mon/' + month;
  };
  const referencePath = (collection, id) => {
    if (!safeId(id)) throw new Error('Invalid reference');
    return collection + '/' + id;
  };

  async function rest(path, body, {allowMissing = false, stage} = {}) {
    const options = {
      headers: {authorization: 'Bearer ' + idToken},
      signal: AbortSignal.timeout(8000),
    };
    if (body !== undefined) {
      options.method = 'POST';
      options.headers['content-type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    const response = await request(endpoint + path, options);
    if (allowMissing && response.status === 404) return null;
    if (!response.ok) {
      const details = await response.json().catch(() => ({}));
      const error = new Error('Firestore request failed');
      error.code = details.error?.status;
      error.httpStatus = response.status;
      error.stage = stage;
      throw error;
    }
    return response.json();
  }

  function checkOwner(expectedOwner) {
    if (expectedOwner !== owner) throw new Error('Owner mismatch');
  }

  return {
    isTransient(error) {
      return error?.name === 'TimeoutError' || error instanceof TypeError ||
        ['ABORTED','DEADLINE_EXCEEDED','UNAVAILABLE','INTERNAL','RESOURCE_EXHAUSTED','ALREADY_EXISTS','FAILED_PRECONDITION'].includes(error?.code);
    },
    async readMonth(expectedOwner, month) {
      checkOwner(expectedOwner);
      return records(await rest('/' + root + '/' + monthPath(month), undefined, {allowMissing:true,stage:'readback'}));
    },
    async transaction(expectedOwner, fn) {
      checkOwner(expectedOwner);
      const {transaction} = await rest(':beginTransaction', {options:{readWrite:{}}},{stage:'begin_transaction'});
      if (!transaction) throw new Error('Missing transaction token');
      const reads = new Map();
      let stagedWrites;
      let committed = false;
      async function read(path,stage) {
        if (!reads.has(path)) {
          const document = name(path);
          const results = await rest(':batchGet', {documents:[document], transaction},{stage});
          const result = results.find(row => row?.found?.name === document || row?.missing === document);
          if (!result) throw new Error('Missing transaction read result');
          reads.set(path, result.found ?? null);
        }
        return reads.get(path);
      }
      async function catalog(field) {
        const document = await read('kv/botinfo','read_catalog');
        return JSON.parse(document?.fields?.[field]?.stringValue ?? 'null');
      }
      try {
        const result = await fn({
          async receipt(id) {
            const document = await read(referencePath('direct_receipts',id),'read_receipt');
            return document ? JSON.parse(document.fields.json.stringValue) : null;
          },
          async legacyExists(id) {
            return Boolean(await read(referencePath('inbox',id),'read_inbox'));
          },
          async accounts() {
            return new Map((await catalog('accts')).map(account => [account.id,account]));
          },
          categories: () => catalog('cats'),
          async month(month) {
            return records(await read(monthPath(month),'read_month'));
          },
          async write(rows, receipt) {
            if (stagedWrites) throw new Error('Transaction already staged');
            const byMonth = new Map();
            for (const {month,row} of rows) {
              const path = monthPath(month);
              if (!reads.has(path) || !safeId(row.id)) throw new Error('Invalid write target');
              if (!byMonth.has(path)) byMonth.set(path, {});
              const fields = byMonth.get(path);
              if (Object.hasOwn(fields,row.id)) throw new Error('Repeated record ID');
              Object.defineProperty(fields,row.id,{value:{stringValue:JSON.stringify(row)},enumerable:true});
            }
            stagedWrites = Array.from(byMonth, ([path, fields]) => ({
              update: {name:name(path),fields:{r:{mapValue:{fields}}}},
              updateMask: {fieldPaths:Object.keys(fields).map(id => 'r.`' + id + '`')},
            }));
            stagedWrites.push({
              update: {name:name(referencePath('direct_receipts',receipt.reference)),fields:{json:{stringValue:JSON.stringify(receipt)}}},
              currentDocument: {exists:false},
            });
          },
        });
        if (stagedWrites) {
          await rest(':commit', {transaction,writes:stagedWrites},{stage:'commit'});
          committed = true;
        }
        return result;
      } finally {
        if (!committed) await rest(':rollback', {transaction}).catch(() => {});
      }
    },
  };
}

module.exports = {createRestStore};
