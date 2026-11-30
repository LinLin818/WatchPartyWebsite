const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const pool = new Pool(
  process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {}
);

pool.on("error", (err) => {
  console.error("Unexpected Postgres error:", err);
});

// Create tables if they don't exist yet
async function initDb() {
  const sql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(sql);
}

module.exports = { pool, initDb };
