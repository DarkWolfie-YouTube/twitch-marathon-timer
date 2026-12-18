# ⚠️ WARNING ⚠️
This release is signed (for windows) and not verified. If the code signing is incorrect, the release is said to not work and may contain malicious code. If you have any issues, please report them [here](https://github.com/DarkWolfie-YouTube/twitch-marathon-timer/issues)


# Changes!

- Gifted subs are no longer counted twice (once per gift and once per recipient).
- Resubs now add time to the timer.
- Changing sub/bits amounts in settings now applies right away, without reconnecting Twitch.
- Fixed a crash when the timer reached zero.
- The timer no longer runs slightly fast; it now counts down against the real clock.
- Duplicate Twitch events are ignored instead of adding time twice.
- Twitch reconnects (session migration) no longer open a second connection.
- Logging out or closing the app no longer hangs if Twitch can't be reached.
- You're told when the connection to Twitch events is lost for good.
- Anonymous gifts and cheers show as "Anonymous".
- Errors are now written to the log properly, and old logs are cleaned up (last 20 kept).
- Updated Electron to 43.10.0 and other packages, fixing known security issues.
- Removed unused packages.


# Known issues

- MacOS Users can't see fonts. 
    This PreRelease is for testing of a fix for this issue.
