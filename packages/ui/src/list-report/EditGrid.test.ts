import { expect, test } from "bun:test";
import { QueryClient } from "@tanstack/react-query";
import { validateCflCells } from "./cellChecks.ts";
import { probeKey } from "../cfl/existence.ts";
import { cfl } from "../cfl/cfl-configs.ts";
import type { ListColumn } from "../types.ts";

test("validateCflCells leaves a cflMustExist: false column's unknown code unmarked", async () => {
  const qc = new QueryClient();
  const help = cfl.salesItems();
  // the probe already answered: SAP has no NEW-1
  qc.setQueryData(probeKey({ dialogConfig: help }, "NEW-1"), { rows: [] });
  const col: ListColumn = { key: "U_CF_ItemCode", label: "Part code", cflConfig: help, metaEditable: true };
  const rows = [{ U_CF_ItemCode: "NEW-1" }];
  const client = {} as never;
  expect(await validateCflCells(qc, client, [col], rows)).toEqual({ "0:U_CF_ItemCode": expect.any(String) });
  expect(await validateCflCells(qc, client, [{ ...col, cflMustExist: false }], rows)).toEqual({});
});
