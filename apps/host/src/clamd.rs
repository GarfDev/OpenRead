//! Submit the exact bytes that were screened and hashed. Never hand clamd a path to reopen.
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    os::unix::net::UnixStream,
    path::Path,
    time::Duration,
};

pub fn check(socket: &Path, data: &[u8]) -> io::Result<()> {
    let mut stream = UnixStream::connect(socket)?;
    let timeout = Some(Duration::from_secs(15));
    stream.set_read_timeout(timeout)?;
    stream.set_write_timeout(timeout)?;
    stream.write_all(b"zINSTREAM\0")?;
    for chunk in data.chunks(64 * 1024) {
        stream.write_all(&(chunk.len() as u32).to_be_bytes())?;
        stream.write_all(chunk)?;
    }
    stream.write_all(&[0; 4])?;
    let mut reply = Vec::new();
    BufReader::new(stream.take(1024)).read_until(0, &mut reply)?;
    if reply != b"stream: OK\0" {
        return Err(io::Error::other(
            "ClamAV rejected the file or could not complete the scan",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::net::UnixListener;

    #[test]
    fn requires_an_explicit_clean_reply() {
        let path = std::env::temp_dir().join(format!("or-{}.sock", std::process::id()));
        let listener = UnixListener::bind(&path).unwrap();
        for reply in [
            b"stream: OK\0".as_slice(),
            b"stream: Test FOUND\0",
            b"error\0",
            b"stream: OK",
            b"",
        ] {
            let socket = listener.try_clone().unwrap();
            let test = std::thread::spawn(move || {
                let (mut stream, _) = socket.accept().unwrap();
                let mut input = [0u8; 21];
                stream.read_exact(&mut input).unwrap();
                assert_eq!(&input, b"zINSTREAM\0\0\0\0\x03abc\0\0\0\0");
                stream.write_all(reply).unwrap();
                drop(socket);
            });
            let passed = check(&path, b"abc").is_ok();
            test.join().unwrap();
            assert_eq!(passed, reply == b"stream: OK\0");
        }
        std::fs::remove_file(&path).unwrap();
        assert!(check(&path, b"abc").is_err());
    }
}
