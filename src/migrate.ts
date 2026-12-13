import { existsSync } from "fs";
import { Low } from "lowdb";
import { JSONFile } from "lowdb/node";
import { datetime } from "./util";

type GameRecord = { time: string; [key: string]: unknown };
type DbShape = Record<string, Record<string, GameRecord>>;

const datetime_UTCtoLocalTimezone = async (file: string) => {
  if (!existsSync(file)) return console.error("File does not exist:", file);
  const db = new Low<DbShape>(new JSONFile(file), {});
  await db.read();
  if (!db.data) return console.error("Database is empty:", file);
  console.log("Migrating", file);
  for (const user in db.data) {
    const games = db.data[user];
    if (!games) continue;
    for (const game in games) {
      const record = games[game];
      if (!record?.time) continue;
      const time1 = record.time;
      const time1s = time1.endsWith("Z") ? time1 : time1 + " UTC";
      const time2 = datetime(new Date(time1s));
      console.log([game, time1, time2]);
      record.time = time2;
    }
  }
  await db.write();
};

const args = process.argv.slice(2);
if (args[0] == "localtime") {
  const files = args.slice(1);
  console.log("Will convert UTC datetime to local timezone for", files);
  files.forEach(datetime_UTCtoLocalTimezone);
} else {
  console.log("Usage: node migrate.js <cmd> <args>");
  console.log("       node migrate.js localtime data/*.json");
}
