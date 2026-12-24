import React from "react";
import styles from "./styles.module.css";

type Props = {
  /** The call, up to the brace that opens its options. */
  call: string;
  options: object;
};

const literal = (value: unknown) =>
  Array.isArray(value)
    ? `[${value.map((item) => JSON.stringify(item)).join(", ")}]`
    : JSON.stringify(value);

/** A helper call with its options highlighted. */
export default function Code({ call, options }: Props): React.JSX.Element {
  return (
    <pre className={styles.code} tabIndex={0}>
      {call}
      {"\n"}
      {Object.entries(options).map(([name, value]) => (
        <b key={name}>{`  ${name}: ${literal(value)},\n`}</b>
      ))}
      {"});"}
    </pre>
  );
}
