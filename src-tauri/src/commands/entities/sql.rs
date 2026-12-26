/// True when a semicolon inside SQL text separates real statements (a second
/// statement would be silently dropped by prepare/execute without the
/// `extra_check` feature, so reject it here). String/blob literals and
/// comments are skipped; identifiers cannot contain raw semicolons.
fn has_statement_tail(sql: &str) -> bool {
    let bytes = sql.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let byte = bytes[index];
        match byte {
            b'\'' | b'"' => {
                let quote = byte;
                index += 1;
                while index < bytes.len() {
                    if bytes[index] == quote {
                        if index + 1 < bytes.len() && bytes[index + 1] == quote {
                            index += 2; // escaped quote
                            continue;
                        }
                        break;
                    }
                    index += 1;
                }
            }
            b'-' if index + 1 < bytes.len() && bytes[index + 1] == b'-' => {
                while index < bytes.len() && bytes[index] != b'\n' {
                    index += 1;
                }
            }
            b'/' if index + 1 < bytes.len() && bytes[index + 1] == b'*' => {
                index += 2;
                while index + 1 < bytes.len() && !(bytes[index] == b'*' && bytes[index + 1] == b'/')
                {
                    index += 1;
                }
            }
            b';' => {
                // Skip whitespace and comments after the separator: a trailing
                // comment is not a second statement.
                let mut rest = &sql[index + 1..];
                loop {
                    rest = rest.trim_start();
                    if let Some(stripped) = rest.strip_prefix("--") {
                        let consumed = stripped.len();
                        let after = &rest[consumed..];
                        let newline = after.find('\n').unwrap_or(after.len());
                        rest = &after[newline..];
                    } else if rest.starts_with("/*") {
                        let end = rest.find("*/").map(|at| at + 2).unwrap_or(rest.len());
                        rest = &rest[end..];
                    } else {
                        break;
                    }
                }
                if !rest.is_empty() {
                    return true;
                }
            }
            _ => {}
        }
        index += 1;
    }
    false
}

pub(super) fn validate_query_sql(sql: &str) -> Result<(), String> {
    let trimmed = sql.trim().to_uppercase();
    if !trimmed.starts_with("SELECT")
        && !trimmed.starts_with("WITH")
        && !trimmed.starts_with("PRAGMA")
    {
        return Err("only SELECT, WITH, and PRAGMA queries are allowed".to_owned());
    }
    if trimmed.starts_with("PRAGMA") {
        // sqlite3_stmt_readonly() reports TRUE for some writing pragmas
        // (writable_schema), so pragmas get their own read-only allowlist;
        // an '=' argument makes even an allowlisted pragma a write.
        const READ_ONLY_PRAGMAS: &[&str] = &[
            "table_info",
            "index_list",
            "index_xinfo",
            "table_list",
            "pragma_list",
            "foreign_keys",
            "journal_mode",
            "page_count",
            "page_size",
            "encoding",
            "user_version",
            "integrity_check",
            "quick_check",
        ];
        let lowered = sql.trim_start().to_lowercase();
        let rest = lowered
            .strip_prefix("pragma")
            .unwrap_or(&lowered)
            .trim_start();
        let name = rest
            .split(|c: char| c.is_whitespace() || c == '(' || c == '=' || c == ';')
            .next()
            .unwrap_or("");
        if !READ_ONLY_PRAGMAS.contains(&name) {
            return Err("only read-only PRAGMA queries are allowed".to_owned());
        }
        if rest.contains('=') {
            return Err("PRAGMA arguments are not allowed".to_owned());
        }
    }
    if has_statement_tail(sql) {
        return Err("only a single statement is allowed".to_owned());
    }
    Ok(())
}

pub(super) fn validate_update_sql(sql: &str) -> Result<(), String> {
    let trimmed = sql.trim().to_uppercase();
    if !trimmed.starts_with("INSERT")
        && !trimmed.starts_with("UPDATE")
        && !trimmed.starts_with("DELETE")
    {
        return Err("only INSERT, UPDATE, and DELETE are allowed".to_owned());
    }
    if has_statement_tail(sql) {
        return Err("only a single statement is allowed".to_owned());
    }
    // No keyword substring scan: it false-positives on identifiers like a
    // "drop_reason" column, and the single-statement + prefix rules above are
    // the actual boundary.
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{validate_query_sql, validate_update_sql};

    #[test]
    fn query_validation_allows_read_statements_only() {
        for sql in [
            "SELECT * FROM messages",
            " with recent AS (SELECT 1) SELECT * FROM recent",
            "pragma table_info(messages)",
            "SELECT ';' AS sep",
            "SELECT 1; -- trailing comment only",
        ] {
            assert!(
                validate_query_sql(sql).is_ok(),
                "expected query to pass: {sql}"
            );
        }
        assert_eq!(
            validate_query_sql("DELETE FROM messages"),
            Err("only SELECT, WITH, and PRAGMA queries are allowed".to_owned())
        );
        // A second statement must error instead of being silently dropped.
        assert_eq!(
            validate_query_sql("SELECT 1; DROP TABLE messages"),
            Err("only a single statement is allowed".to_owned())
        );
        assert!(validate_query_sql("SELECT 1; INSERT INTO settings VALUES (1, 'x')").is_err());
        // sqlite reports some writing pragmas as readonly; the allowlist is the guard.
        assert!(validate_query_sql("PRAGMA writable_schema = 1").is_err());
        assert!(validate_query_sql("pragma journal_mode = WAL").is_err());
        assert!(validate_query_sql("PRAGMA table_info(messages)").is_ok());
    }

    #[test]
    fn update_validation_allows_single_dml_statements() {
        for sql in [
            "INSERT INTO settings VALUES (?1, ?2)",
            " update settings SET value = ?1",
            "DELETE FROM settings WHERE name = ?1",
            "UPDATE settings SET value = 'contains; semicolon' WHERE name = ?1",
        ] {
            assert!(
                validate_update_sql(sql).is_ok(),
                "expected update to pass: {sql}"
            );
        }
        assert!(validate_update_sql("DROP TABLE settings").is_err());
        assert_eq!(
            validate_update_sql("DELETE FROM settings; VACUUM"),
            Err("only a single statement is allowed".to_owned())
        );
        // Identifiers that merely contain a scary substring must not be rejected.
        assert!(validate_update_sql("UPDATE tickets SET drop_reason = ?1 WHERE id = ?2").is_ok());
    }
}
