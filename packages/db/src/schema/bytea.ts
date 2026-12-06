import { customType } from "drizzle-orm/pg-core";

// node-postgres reads bytea as a Buffer and writes one as is.
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
