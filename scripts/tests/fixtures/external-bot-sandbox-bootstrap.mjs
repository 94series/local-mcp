import { assertTestIsolation, restrictTestNetwork } from "./external-bot-isolation-guard.mjs";

throw new Error("External Bot service tests are disabled pending verified operating-system isolation");

const isolation = assertTestIsolation();
restrictTestNetwork(isolation.port);
