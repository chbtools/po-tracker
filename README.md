# po-tracker

Mobile-friendly purchase order tracker for plant maintenance. The page is static and hosted on GitHub Pages. Purchase orders save to the Google Sheet **PO Tracker Data**. Invoice files are stored in Drive, and the sheet keeps the link.

Live site: https://chbtools.github.io/po-tracker/

Sheet: https://docs.google.com/spreadsheets/d/1FmUaZwbHZrtQAOiEnMiZ8ztJ0N8OX96uEJP5HaQ-Heg/edit

Do not create another spreadsheet. The sheet already has the header row and the two Simpson Strong-Tie purchase orders.

## Connect the sheet

A computer is easier for the first two steps. The last step works on a phone.

1. Open the sheet above. Click **Extensions → Apps Script**.
2. Delete whatever is in the editor and paste in all of `Code.gs` from this repo. Click **Save**.
3. Near the top, change `CHANGE-ME` to an access code you choose. Save again. Do not put that code in GitHub.
4. In the function menu, choose **setup** and click **Run**. Google asks you to allow the script. Choose your account, then **Advanced → Go to (project name) → Allow**.
5. Click **Deploy → New deployment**. Click the gear, choose **Web app**. Set **Execute as: Me** and **Who has access: Anyone**. Click **Deploy** and copy the web app URL. It ends in `/exec`.
6. Open the tracker, tap **Connection**, paste the web app URL, enter the same access code, and tap **Save and load**.

If this phone still has purchase orders saved in the browser, the page offers to upload the ones that are not already on the sheet. That upload adds rows. It does not replace or delete rows already on the sheet.

To change the code later, edit `ACCESS_CODE` in Apps Script, then **Deploy → Manage deployments → Edit → Version: New version → Deploy**. The URL stays the same. Enter the new code in the tracker.

Until the connection is saved, the tracker still opens and says the sheet is not connected. It then uses the purchase orders saved in that browser.
