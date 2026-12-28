# RV-2FR robot station simulator

A simulator of the Festo MPS Assembly Robot Station with a Mitsubishi RV-2FR arm, and a way to operate up to four real robots with CR800 controllers from any lab PC.

- **[Website](#website-for-students)**: each student gets their own virtual robot in the browser, anywhere.
- **[Gateway](#the-robot-pc)**: a program on one PC in the lab, the *robot PC*. Only this PC is connected to the robots. Students open it from the website with the button **Real robots**. Nothing is installed on their PCs except a certificate.

> **Status:** everything has been tested with virtual controllers only. Nothing has been tested on a real controller yet. The functions of each robot stay locked until it passes the stages in [Commissioning](#commissioning-a-real-robot).

> **This app is not a safety device.** STOP in the app is an ordinary network command. For safety, use the emergency stop at the station.

## Operating the real robots

1. Sign in on the website and select **Real robots**. A new tab shows the four robots.
2. Open a robot. Everybody can watch and press **STOP**.
3. Select **Ask to operate**. If somebody else operates it, you join the waiting list.
4. The instructor checks the station, selects **Unlock** on the robot PC and chooses how long it lasts.
5. Operate the robot. Select **Finish** when you are done.

| | |
|---|---|
| Who may watch | Everybody who is approved on the website |
| Who may ask to operate | People with the **Real robot** tick on the website, and the administrator |
| Who may unlock and lock | The same people, but only in a browser on the robot PC itself |
| How many at once | One person per robot and one robot per person, so four people |

A turn ends when the operator finishes, signs out or loses the tick, when somebody locks the robot, or when the time is over that was chosen at the unlock, 12 hours at most. It never lasts longer than the operator's sign-in, which also ends after 12 hours. If the operator's window closes, it ends at once. If their PC or network stops answering, it ends after 3 seconds. **Every end stops the arm and a running program.** The next person needs a new unlock. The servo stays on, as after any STOP.

**For the instructor**

- Stand where you can see every unlocked arm and reach its emergency stop. Unlock fewer robots if you can't watch them all.
- Stay at the robot PC while anyone operates. **STOP ALL** stops every robot.
- An unlock can last a whole day. When you leave, or when a robot is not needed any more, select **Lock**. Nobody else can operate that robot before.
- Use a Windows account on the robot PC that students don't have. Lock Windows when you leave.

**Against mix-ups**

- Each robot has a number and a colour. They are in the header and in every question. Put the same number on the station.
- One window always belongs to one robot.
- A robot belongs to the serial number of its controller. If another controller answers, the app disconnects. If a controller sends no serial number, somebody has to confirm the robot by hand at every connection.
- Every robot has its own programs, backups, logs, limits and stages.
- Before a program is sent, the app lists every position that changes. Only the administrator can send `UBP`, because it holds the positions of the station.

## The robot PC

**Wiring**

- Connect the controllers to a **separate** network switch, and only the second network port of the robot PC to that switch. Never connect this switch to the lab network or Wi-Fi. Anybody who can reach a controller directly gets around every check of this app.
- Give the second port the address 192.168.0.10, mask 255.255.255.0 and **no gateway**. Don't use a network bridge or Internet Connection Sharing.
- Every CR800 leaves the factory as 192.168.0.20. Give each its own address **before** they are connected together: 192.168.0.21 for Robot 1 up to .24 for Robot 4. Back up each controller with RT ToolBox first.
- Enter the same addresses in the app: **Real robots → Addresses**. Only the administrator sees this page. It also works during a tryout, for the next start with the real robots.

**Set up once**

1. Install Node.js 22.18 or newer and Git, then run `npm install` in the project folder.
2. Copy `.env.example` to `.env` and fill it in. `VITE_ROBOT_ADDRESS` is the fixed address of this PC in the lab.
3. Make the certificate. It encrypts the connection and proves to the browser that this is the robot PC:

   ```powershell
   npm run certificate
   ```

4. Allow the lab PCs through the firewall. Adjust the addresses and the name of the network port, and run this in PowerShell **as administrator**:

   ```powershell
   New-NetFirewallRule -DisplayName "RV-2FR gateway" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 4380 -LocalAddress 10.0.0.5 -RemoteAddress 10.0.0.0/24 -InterfaceAlias "Ethernet"
   ```

   If Windows itself asks whether to allow Node.js, select **Cancel**. That rule would be too wide.
5. Copy `data/certificate/gateway.crt` to every lab PC and to the robot PC, and install it there as administrator. **Never copy `gateway.key`.**

   ```powershell
   Import-Certificate -FilePath .\gateway.crt -CertStoreLocation Cert:\LocalMachine\Root
   ```

   The certificate is valid for two years and only for this one address. Use Edge or Chrome.
6. On the website, set the **Real robot** tick for the people who may operate.

**Every day**

```powershell
npm start
```

Then open the website on the robot PC too, sign in and select **Real robots**. Keep the program window open. Ctrl+C stops the robots and closes the program. If the program is killed or the PC loses power, a jog ends, but a running robot program **goes on**: use the emergency stop.

**Good to know**

- Signing in needs the internet. After that, people can go on for 12 hours without it. One hour before the end a message appears.
- A change of the list on the website counts here within half a minute. If the website can't be reached, nobody loses access.
- After a restart of the program everybody selects **Real robots** on the website again.
- A sign-in ends 15 minutes after the last window was closed.
- A person with full access to the files of the robot PC can change the app.

**Try it without robots**

```powershell
npm run stand-in
```

This starts four stand-in controllers instead of the real ones, with their own data in `data/stand-in`. A yellow bar says so.

## First cycle with the virtual robot

On the website:

1. On **Station**, select **Servo on**, then **Start program** (MAIN).
2. Tick **Keep Reset pressed**. The robot moves home. It homes only while Reset is held.
3. When the Start lamp blinks, click **Start** on the control panel. Untick the Reset box.
4. Under **Workpieces**, add a red, silver or black cylinder.

The grey line at the top of the control panel always says what the program is waiting for.

## Screens

| Screen | What you do there |
|---|---|
| **Station** | Watch the station in 3D, use the control panel, add workpieces, refill or empty magazines, make faulty parts, run the simulation up to 10× faster |
| **Jog** | Move by joint, XYZ or tool. Hold a button to move, or use steps. Choose the tool, open and close the hand, save the current position in a program |
| **Programs** | Copy programs between your account (or the folder of a real robot) and the controller, download and upload `.prg` files, compare, edit text and positions, check for errors |
| **Monitor** | Position, program slots, named inputs and outputs, variables, alarms, trend, CSV log |
| **Users**, **Student programs** | Website only, for the administrator |
| **Robots** | Real robots only: who operates what, unlock, lock, STOP |
| **Addresses** | Real robots only, for the administrator: the fixed address of each robot |
| **Connection** | Real robots only: connect, limits, commissioning stages, every command sent |

## Programs and files

| Folder | Contents |
|---|---|
| `programs/backup` | Your 14 original programs. The app never changes them |
| `programs/festo-original` | Festo's older slide version, for reference. Only on the original PC, not in the Git repository |
| `data/robots.json` | Name, colour, address and serial number of each robot |
| `data/robots/1` to `4` | For each robot: `programs`, `backups` (dated copies, made before anything is replaced), `logs`, `stages.json` |
| `data/certificate` | Certificate and its private key. Never pass on the key |
| `data/stand-in` | Data of the tryout with stand-in controllers |

Git ignores the `data` folder. Robot 1 starts with a copy of the programs, backups and logs of the earlier version, directly in `data`. The files of that version (`programs`, `virtual`, `backups`, `logs`, `auth.json`, `users.json`, `sessions.json`) are not used any more.

You don't need to type line numbers. **Check** and **Save** number the lines in the order shown.

To teach a position such as `P1`: use it in the program (`Mov P1`) and select **Save**. Jog the arm to the place. On **Jog**, under **Teach position**, choose the program and `P1`, then select **Save current position**. Send the program to the controller.

When you send a program, the app:

1. refuses if any program is running,
2. on a real robot, lists what changes, asks, and saves the controller's version in `backups`,
3. sends the program and saves it in the controller,
4. reads it back and compares every line and position.

If the connection breaks before the save, the virtual controller keeps its old program. Confirm this on the real one in stage B.

## Website for students

Students open the website, sign in with Google and practise with their own virtual robot. Their programs are saved to their account. They start with the 14 original programs, and **Restore original** brings one back. Reloading the page restarts the virtual robot. The sign-in ends when the browser closes.

The administrator also has **Users** (paste many emails at once) and **Student programs** (read, not change).

**To use your program on a real robot**, open the robot, get it unlocked, and select **Open from website** on **Programs**. This copies it to the folder of the robot. Check it, then send it to the controller. **Upload .prg** does the same with a file.

The **Real robot** tick on **Users** decides who may operate the real robots and, on the robot PC itself, who may unlock them.

**Set up once**

1. In the [Firebase console](https://console.firebase.google.com/), create a project on the free Spark plan.
2. Under **Authentication**, turn on **Google**. Create a **Firestore** database in production mode. Its location cannot be changed later.
3. Add a **web app** and copy its values into `.env`, see `.env.example`. Fill in both addresses there too. None of these values are secret.
4. In Firestore, create the collection `admins` with a document named like your email in lower-case letters, and in it the field `role` = `admin`. Administrators can only be set here.
5. Install the Firebase tool with `npm install -g firebase-tools`, run `firebase login`, then `firebase use --add` and choose the project.
6. Put it online:

   ```powershell
   npm run deploy:site
   ```

**Good to know**

- Rules in `firestore.rules` protect the email list and the saved programs. The files of the simulator itself, with the original programs, can be downloaded by anyone.
- The free plan allows 360 MB of downloads a day, about 70 first visits. Later visits need much less. Above the limit the site pauses until the next day.
- The website keeps no dated backups. Download a program to keep an old version.

## Commissioning a real robot

Do this for **each** robot, one at a time, with two people. One operates the app on the robot PC. The other stands at the emergency stop with the teaching box. Connect only this one robot to the switch at first.

**Prepare**

- [ ] Back up all programs and parameters with RT ToolBox first.
- [ ] Wiring and addresses are as described under [The robot PC](#the-robot-pc).
- [ ] Check in the controller parameters that a TCP port for RT ToolBox / R3 protocol is open. The app tries port 10001.
- [ ] Close RT ToolBox, so that only one program talks to the controller.
- [ ] Enclosure closed, nobody inside, emergency stop tested.

Get the robot unlocked, go to **Connection**, check that it shows this robot, and select **Connect to real robot**. After each stage select **Record result**.

**Stage A: monitor (read only)**. Unlocks program transfer.

- [ ] The number on the station is the number in the app, and the arm in the app follows this arm. Note whether **Serial number** shows the number on the type plate of the controller.
- [ ] Robot model and controller match the type plates. (The Drive folder says RV-2FL, the station manual RV-2FRB. If the arm is a long-arm model, stop: the geometry in this app would be wrong.)
- [ ] Joint and XYZ values match the teaching box in three different poses, with the same tool selected.
- [ ] Each input and output changes in the app when it changes at the station.
- [ ] The program list matches the teaching box.

**Stage B: program transfer**. Unlocks servo, gripper and jog at up to 10 %.

- [ ] Copy every program from the controller to the robot's folder and keep a copy elsewhere.
- [ ] Create a program with only `1 End`, send it, and check it on the teaching box.
- [ ] Unplug the cable while sending the test program. The old version must still be there.
- [ ] Sending is refused while a program runs.

**Stage C: low-speed jog**. Unlocks program start, outputs and higher speed.

- [ ] Move the arm to free space with the teaching box first.
- [ ] One joint moves the right way at low speed. Then try XYZ, then Tool.
- [ ] The arm stops when the button is released.
- [ ] Operate from a lab PC and unplug **its** network cable during a jog, then during a slow test program. The arm stops, at the program after about 3 seconds.
- [ ] The arm stops when the network cable of the controller is unplugged during a jog. Measure how far it travels.
- [ ] STOP on another PC stops a jog and a program.
- [ ] The emergency stop works while the app is jogging.
- [ ] Measure one large and one small step. Their size on the real controller is not known.

When all four robots have passed, try two at once, then four.

If something does not match, open the command log on **Connection** and note the command and the reply.

## Limits built in for the real robot

- Nothing is connected at the start. Connecting needs an unlock and a confirmation, and the window shows a red banner.
- After STOP, a jog starts again only when the button was released, and a start that was still on its way is not sent.
- Jog commands repeat about every 50 ms while the button is held. They end when you release the button, when the window loses focus, or when the page or the app closes. The open-source client says that the controller itself stops after about 140 ms without a command. Stage C checks this.
- The speed limit is 10 % at every connection and for every new operator. The lowest tool height is then at least 40 mm.
- Before and during a jog the app checks the joint limits and the lowest tool height, and looks further ahead at higher speed. It does **not** check collisions with the station.
- Servo on, program start, the hand and outputs each need a confirmation.

## What is not certain

**The Ethernet commands are not official.** Mitsubishi does not publish them (document BFP-A4288). This app follows the open-source client [Melfa.Robot](https://github.com/PalaIndustrial/Melfa.Robot). Open points:

- whether a CR800 accepts jog commands from a PC. If not, the documented `Mxt` command is the other way, and it still has to be built;
- the format of the program directory. The app therefore asks for programs by name. Add other names under **Other names**;
- how the controller marks the end of its position list. After reading a program, check that no position is missing;
- whether port 10001 is the right one on your controller;
- whether the controller reports its serial number at the start of the connection. If not, confirm the robot by hand at every connection.

**Some behaviour of the programs is assumed**, because the BASIC manual could not be read in full: priorities between slots, details of `Cnt`, acceleration, and that `Ovrd` and `Spd` return to their old values after `CallP`. Use the simulated cycle time as a rough guide only.

**The station layout is partly estimated.** Pick and place points come from your `UBP.prg`. Conveyor length, sensor positions, cylinder speeds, part sizes and the notch angles are estimates that fit your programs. Alarm numbers from 9001 up belong to this simulator, not to Mitsubishi.

**Not included:** other MPS stations, PLC simulation, collision detection, and BASIC commands that your programs don't use. Such a command stops with its line number.

## For developers

```powershell
npm test
```

```powershell
npm run typecheck
```

The rules of the website's database are tested with the local Firebase emulator. It needs Java and `firebase-tools`:

```powershell
npm run test:rules
```

| Folder | Contents |
|---|---|
| `packages/core` | Kinematics, motion, program files |
| `packages/basic` | MELFA-BASIC parser and interpreter |
| `packages/station` | Conveyor, magazines, sensors, workpieces |
| `packages/controller` | Virtual controller and its Ethernet server, used by the website, the tests and the tryout |
| `packages/link` | Robot client (over Ethernet or in memory), stage locks and safety limits |
| `packages/host` | Handles the requests of the screens, one for each real robot, one for each student on the website |
| `apps/server` | Gateway: sign-in (`auth.ts`, `cloud.ts`), robots (`robots.ts`), who may operate (`operator.ts`), requests (`gateway.ts`) |
| `apps/web` | Screens of the gateway. The website uses most of them too |
| `apps/site` | Website: Firebase sign-in, saved programs, virtual robot in a Web Worker |

`RV2FR_DATA` sets another data folder. The port is part of `VITE_ROBOT_ADDRESS`.

Robot models in `assets/rv2fr`: © Mitsubishi Electric, Apache-2.0, see the licence file there. Command formats: from Melfa.Robot, © Victor Tseng, BSD-3-Clause.
