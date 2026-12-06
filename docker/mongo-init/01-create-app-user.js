// Runs only when the MongoDB data volume is initialized for the first time.
// The root account is created by the official image; the app account is scoped
// to this database and receives only readWrite on that database.
const databaseName = process.env.MONGO_INITDB_DATABASE || "medicore";
const appUser = process.env.MONGO_APP_USER;
const appPassword = process.env.MONGO_APP_PASSWORD;

if (!appUser || !appPassword) {
  throw new Error("MONGO_APP_USER and MONGO_APP_PASSWORD are required");
}

const appDatabase = db.getSiblingDB(databaseName);
if (!appDatabase.getUser(appUser)) {
  appDatabase.createUser({
    user: appUser,
    pwd: appPassword,
    roles: [{ role: "readWrite", db: databaseName }],
  });
}
