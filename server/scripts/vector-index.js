/**
 * vector-index.js
 *
 * Checks (and, if missing, creates) the Atlas Vector Search index that
 * src/repositories/knowledgeChunk.repository.js queries as 'vector_index'.
 *
 * Why this exists: $vectorSearch against a missing or still-building index
 * does NOT error -- it silently returns zero results, so retrieval (and
 * `npm run eval`) reads 0.000 everywhere with no hint why. Keeping the index
 * definition in code also means a fresh cluster can be set up from the repo
 * instead of by hand in the Atlas UI.
 *
 *   npm run index:check     -> prints the index status
 *   npm run index:ensure    -> creates it if missing, then waits until READY
 */
import mongoose from 'mongoose';
import { env } from '../src/config/env.js';
import { connectDatabase, disconnectDatabase } from '../src/config/db.js';

const INDEX_NAME = 'vector_index';
const COLLECTION = 'knowledgechunks';
const DEFINITION = {
  fields: [
    {
      type: 'vector',
      path: 'embedding',
      numDimensions: env.EMBEDDING_DIMENSIONS,
      similarity: 'cosine',
    },
    // filter fields must match exactly what vectorSearchKnowledgeChunks() filters on
    { type: 'filter', path: 'status' },
    { type: 'filter', path: 'department' },
  ],
};

const ensure = process.argv.includes('--ensure');

function describe(idx) {
  if (!idx) return 'MISSING';
  const fields = JSON.stringify(idx.latestDefinition?.fields ?? []);
  return `${idx.status} (queryable: ${idx.queryable}) fields=${fields}`;
}

async function findIndex(collection) {
  const all = await collection.listSearchIndexes().toArray();
  return { all, idx: all.find((i) => i.name === INDEX_NAME) };
}

async function main() {
  await connectDatabase();
  const collection = mongoose.connection.db.collection(COLLECTION);
  const docs = await collection.countDocuments();
  const withEmbedding = await collection.countDocuments({ 'embedding.0': { $exists: true } });
  console.log(`\n  ${COLLECTION}: ${docs} documents, ${withEmbedding} with an embedding`);

  let { all, idx } = await findIndex(collection);
  console.log(
    `  search indexes on this collection: ${all.map((i) => i.name).join(', ') || '(none)'}`
  );
  console.log(`  ${INDEX_NAME}: ${describe(idx)}`);

  if (!ensure) return;

  if (!idx) {
    console.log(`\n  creating ${INDEX_NAME} ...`);
    await collection.createSearchIndex({
      name: INDEX_NAME,
      type: 'vectorSearch',
      definition: DEFINITION,
    });
  }

  // Wait until Atlas reports it queryable (building takes ~1-3 min on M0).
  for (let i = 0; i < 40; i += 1) {
    ({ idx } = await findIndex(collection));
    if (idx?.queryable) {
      console.log(`  ${INDEX_NAME}: ${describe(idx)}\n  ready -- run npm run eval`);
      return;
    }
    process.stdout.write(`  waiting (${idx?.status ?? 'MISSING'}) ...\r`);
    await new Promise((r) => setTimeout(r, 10000));
  }
  console.log(`\n  still not queryable after ~7 min: ${describe(idx)}`);
}

main()
  .catch((err) => {
    console.error(`\nvector-index failed: ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => disconnectDatabase());
