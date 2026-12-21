import { assertTestIsolation, restrictTestNetwork } from "./external-bot-isolation-guard.mjs";

const isolation = assertTestIsolation();
restrictTestNetwork(isolation.port);
