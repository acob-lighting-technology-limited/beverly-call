# Beverly Call desktop (Windows)

The live web app in its own window. While a call rings it jumps on top of everything; closing it hides it in the system
tray so calls still ring; it starts with Windows.

    npm install
    npm test          # which addresses are trusted
    npm run smoke     # a ringing call brings the window forward
    npm run dist      # builds dist/Beverly-Call-Setup.exe

Give agents `Beverly-Call-Setup.exe`. It is not code-signed, so Windows shows "Windows protected your PC":
choose **More info**, then **Run anyway**. Then sign in once and allow the microphone.

The app loads the website, so web updates need no reinstall.
