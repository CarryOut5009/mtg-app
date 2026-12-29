MY CARDS - setup (do steps 1-3 on your PC)

1. PUT THE APP ONLINE (free)
   - Sign in or sign up at github.com.
   - Top right "+" > New repository. Name: mtg-app. Public. Create.
   - Click "uploading an existing file". Unzip this download, drag in ALL the files, Commit changes.
   - In the repository: Settings > Pages. Source: "Deploy from a branch". Branch: main, /(root). Save.
   - After a few minutes your app is at https://YOURNAME.github.io/mtg-app/

2. MAKE A PRIVATE PLACE FOR YOUR COLLECTION
   - "+" > New repository. Name: mtg-data. PRIVATE. Tick "Add a README". Create.

3. MAKE A KEY
   - Your picture > Settings > Developer settings > Personal access tokens > Fine-grained tokens > Generate new token.
   - Name: My Cards. Pick an expiration (when it runs out, make a new one the same way).
   - Repository access: Only select repositories > mtg-data.
   - Permissions > Repository permissions > Contents: Read and write.
   - Generate, copy the token, and save it in your password manager.

4. IPHONE
   - Open your app address in Safari > Share button > Add to Home Screen.
   - Open it from the new icon (do setup there, not in Safari).
   - Setup tab: Data repository = YOURNAME/mtg-data, paste the token, Save and sync.

5. PC
   - Open the same address in any browser and enter the same two values in Setup.

The top button shows "Sync: done" when your changes are saved. Tap it to sync now.
