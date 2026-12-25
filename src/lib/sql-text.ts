/**
 * `sql` for a statement put together from hundreds of pieces, as the people search's is.
 *
 * Drizzle keeps every piece as an object of its own, and asks each what kind it is, one kind after
 * another, whenever the statement is sent. For that statement this took about as long as Postgres
 * needed to run it. Here a piece is only the text around its values, joined as soon as it is put
 * into another one, and Drizzle gets a single flat statement at the end (`toSql`). Used the same
 * way: whatever is not a piece is sent as a parameter.
 */
import { sql as drizzleSql, type SQL } from "drizzle-orm";

/**
 * `values` go between the parts of `text`, which are one more. Both are closed to the rest of the
 * code, so that text gets into a statement in no other way than as written there or through `sql.raw`.
 */
class SqlText {
  private constructor(private readonly text: string[], private readonly values: unknown[] = []) {}

  /** Adds to the end of this one. */
  private add(value: unknown): void {
    if (!(value instanceof SqlText)) {
      this.values.push(value);
      this.text.push("");
      return;
    }
    this.text[this.text.length - 1] += value.text[0];
    for (let i = 0; i < value.values.length; i++) {
      this.values.push(value.values[i]);
      this.text.push(value.text[i + 1]);
    }
  }

  static ofTemplate(text: TemplateStringsArray, ...values: unknown[]): SqlText {
    const whole = new SqlText([text[0]]);
    values.forEach((value, i) => {
      whole.add(value);
      whole.text[whole.text.length - 1] += text[i + 1];
    });
    return whole;
  }

  /** Text as it is, so never anything typed or stored: as Drizzle's `sql.raw`. */
  static raw(text: string): SqlText {
    return new SqlText([text]);
  }

  static join(pieces: SqlText[], separator: SqlText): SqlText {
    const whole = new SqlText([""]);
    pieces.forEach((piece, i) => {
      if (i) whole.add(separator);
      whole.add(piece);
    });
    return whole;
  }

  /** For Drizzle, with a parameter for each value, or the condition of Drizzle's own that it is. */
  static toDrizzle<T>({ text, values }: SqlText): SQL<T> {
    return drizzleSql<T>(Object.assign([...text], { raw: text }), ...values);
  }
}

export type { SqlText };

export const sql = Object.assign(SqlText.ofTemplate, { raw: SqlText.raw, join: SqlText.join });

export const toSql = SqlText.toDrizzle;
