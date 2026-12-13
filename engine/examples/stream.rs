// JSON-lines replay for diagnostics and automated UI tests, with no open socket.
use homebase::protocol::{Session, now_ms};
use std::io::{self, BufRead};
fn main() {
    let mut session = Session::new(serde_json::Value::Null, now_ms());
    println!("{}", session.hello());
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let msg = if line == "tick" {
            session.tick(now_ms())
        } else {
            session.handle(&line, now_ms())
        };
        println!("{msg}");
    }
}
