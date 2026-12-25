//! Local functional interop harness; synthetic JSON requests on stdin only.
use std::{io::{self, BufRead, Write}, slice};
use zeroize::Zeroize;
use ghostel_mls_native::{ghostel_mls_free, ghostel_mls_invoke};

fn main() -> io::Result<()> {
    let stdin = io::stdin();
    let mut input = String::new();
    let mut reader = stdin.lock();
    let mut stdout = io::stdout().lock();
    while reader.read_line(&mut input)? != 0 {
        let mut length = 0;
        let output = unsafe { ghostel_mls_invoke(input.as_ptr(), input.len(), &mut length) };
        if output.is_null() {
            writeln!(stdout, "{{\"error\":\"native boundary failed\"}}")?;
        } else {
            let result = stdout.write_all(unsafe { slice::from_raw_parts(output, length) });
            unsafe { ghostel_mls_free(output, length) };
            result?;
            writeln!(stdout)?;
        }
        stdout.flush()?;
        input.zeroize();
        input.clear();
    }
    Ok(())
}
