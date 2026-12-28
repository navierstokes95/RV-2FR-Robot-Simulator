# RV-2FR robot station simulator

A simulator of the Festo MPS Assembly Robot Station with a Mitsubishi RV-2FR arm. The same app can also connect to the real CR800 controller over Ethernet.

There are two versions:

- **Local app** (`npm start`): runs on one PC. Only this version can reach the real robot.
- **[Website](#website-for-students)**: each student gets their own virtual robot in the browser. It never talks to the real robot.

> **Status:** everything has been tested with the virtual controller only. Nothing has been tested on a real controller yet. The functions for the real robot stay locked until you pass the stages in [Commissioning](#commissioning-the-real-robot).

> **This app is not a safety device.** STOP in the app is an ordinary network command. For safety, use the emergency stop at the station.

## Start

You need Node.js 22.18 or newer. The first time, run this in the project folder:

```powershell
npm install
```

Then, every time:

```powershell
npm start
```

Open http://localhost:4380 and sign in with Google. The first time, do [Set up sign-in](#set-up-sign-in) before this. The app answers only on this PC. Close it with Ctrl+C.

The app always starts with the virtual controller.

## Set up sign-in

Only approved Google accounts can use the app. Until this is set up, nobody can get in. You need to do it once per PC.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project.
2. Open **Google Auth Platform** and set up the consent screen. Choose **External** as the audience, then **publish** the app. While its status is "Testing", only test users listed at Google can sign in.
3. Under **Clients**, create a client of type **Desktop app**. Copy its client ID and client secret.
4. Copy `auth.example.json` to `data/auth.json`:

   ```powershell
   New-Item -ItemType Directory -Force data; Copy-Item auth.example.json data/auth.json
   ```

5. Fill in `clientId`, `clientSecret` and `admin`. `admin` is the email of the administrator.
6. Reload the page in the browser and sign in.

Keep `data/auth.json` private. Git ignores the `data` folder.

**Daily use**

- The administrator approves and removes emails on the **Users** screen. A removed person is signed out at once.
- Only people with the **Real robot** tick, and the administrator, can connect to the real robot. The tick is off at first. While the real robot is connected, everyone else can only watch, edit programs on the PC and press STOP. Removing the tick stops that person's jog at once.
- Signing in needs an internet connection. It then lasts 12 hours, also offline and after a restart of the app. Sign in before you connect the PC to the robot's network.
- One hour before the end a message offers **Sign in again**. After the end, only STOP works in a window that is still open. A running program continues.
- On a shared PC, select **Sign out** when you finish. A running program continues.

**What this does not protect:** a person with full access to the files of this PC can change the app or its list. Other programs on this PC can reach the virtual controller, and any device on the robot's network can reach the real one. Use separate Windows accounts if this matters.

## First cycle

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
| **Programs** | Copy programs between PC and controller, download and upload `.prg` files, compare, edit text and positions, check for errors |
| **Monitor** | Position, program slots, named inputs and outputs, variables, alarms, trend, CSV log |
| **Connection** | Choose the controller, set limits, record commissioning stages, see every command sent |
| **Users** | Approve and remove emails, allow the real robot. Only for the administrator |

## Programs and files

| Folder | Contents |
|---|---|
| `programs/backup` | Your 14 original programs. The app never changes them |
| `programs/festo-original` | Festo's older slide version, for reference. Only on the original PC, not in the Git repository |
| `data/programs` | The PC copies that you edit in the app |
| `data/virtual` | Programs in the virtual controller |
| `data/backups` | Dated copies, made before anything is replaced |
| `data/logs` | CSV logs |
| `data/auth.json` | Settings for the sign-in with Google. Keep it private |
| `data/users.json`, `data/sessions.json` | Approved emails and current sign-ins |

To start again with the original programs, close the app and delete `data/programs` and `data/virtual`.

You don't need to type line numbers. **Check** and **Save on PC** number the lines in the order shown.

To teach a position such as `P1`: use it in the program (`Mov P1`) and select **Save on PC**. Jog the arm to the place. On **Jog**, under **Teach position**, choose the program and `P1`, then select **Save current position**. Send the program to the controller.

When you send a program, the app:

1. refuses if any program is running,
2. saves the controller's version in `data/backups`,
3. sends the program and saves it in the controller,
4. reads it back and compares every line and position.

If the connection breaks before the save, the virtual controller keeps its old program. Confirm this on the real one in stage B.

## Website for students

Students open the website, sign in with Google and practise with their own virtual robot. Their programs are saved to their account. They start with the 14 original programs, and **Restore original** brings one back. Reloading the page restarts the virtual robot. The sign-in ends when the browser closes.

The administrator also has **Users** (paste many emails at once) and **Student programs** (read, not change).

**To use a student's program on the real robot**

1. On the website, open the program and select **Download .prg**.
2. In the local app on the robot PC, select **Upload .prg** on **Programs**. An existing program is copied to `data/backups` first.
3. Check it, then send it to the controller as usual.

The **Real robot** button on the website only opens the local app on the same PC. The website and the local app have **separate lists**. The tick on the website shows the button. The tick in the local app gives the permission.

**Set up once**

1. In the [Firebase console](https://console.firebase.google.com/), create a project on the free Spark plan.
2. Under **Authentication**, turn on **Google**. Create a **Firestore** database in production mode. Its location cannot be changed later.
3. Add a **web app** and copy its values into `.env`, see `.env.example`. These values are not secret.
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

## Commissioning the real robot

Do this with two people. One operates the app. The other stands at the emergency stop with the teaching box.

**Prepare**

- [ ] Back up all programs and parameters with RT ToolBox first.
- [ ] Set the PC's network adapter to the robot's network, for example 192.168.0.10, mask 255.255.255.0. The controller's factory address is 192.168.0.20.
- [ ] Check in the controller parameters that a TCP port for RT ToolBox / R3 protocol is open. The app tries port 10001.
- [ ] Close RT ToolBox, so that only one program talks to the controller.
- [ ] Enclosure closed, nobody inside, emergency stop tested.

Go to **Connection**, enter the address and select **Connect to real robot**. After each stage select **Record result**.

**Stage A: monitor (read only)**. Unlocks program transfer.

- [ ] Robot model and controller match the type plates. (The Drive folder says RV-2FL, the station manual RV-2FRB. If the arm is a long-arm model, stop: the geometry in this app would be wrong.)
- [ ] Joint and XYZ values match the teaching box in three different poses, with the same tool selected.
- [ ] Each input and output changes in the app when it changes at the station.
- [ ] The program list matches the teaching box.

**Stage B: program transfer**. Unlocks servo, gripper and jog at up to 10 %.

- [ ] Copy every program from the controller to the PC and keep a copy elsewhere.
- [ ] Create a program with only `1 End`, send it, and check it on the teaching box.
- [ ] Unplug the cable while sending the test program. The old version must still be there.
- [ ] Sending is refused while a program runs.

**Stage C: low-speed jog**. Unlocks program start, outputs and higher speed.

- [ ] Move the arm to free space with the teaching box first.
- [ ] One joint moves the right way at low speed. Then try XYZ, then Tool.
- [ ] The arm stops when the button is released.
- [ ] The arm stops when the network cable is unplugged. Measure how far it travels.
- [ ] The emergency stop works while the app is jogging.
- [ ] Measure one large and one small step. Their size on the real controller is not known.

If something does not match, open the command log on **Connection** and note the command and the reply.

## Limits built in for the real robot

- Every start is on the virtual controller. The real robot needs a confirmation and shows a red banner.
- Jog commands repeat about every 50 ms while the button is held. They end when you release the button, when the window loses focus, or when the page or the app closes. The open-source client says that the controller itself stops after about 140 ms without a command. Stage C checks this.
- The speed limit is 10 % at every connection. The lowest tool height is set to at least 40 mm.
- Before and during a jog the app checks the joint limits and the lowest tool height, and looks further ahead at higher speed. It does **not** check collisions with the station.
- Servo on, program start, the hand and outputs each need a confirmation.

## What is not certain

**The Ethernet commands are not official.** Mitsubishi does not publish them (document BFP-A4288). This app follows the open-source client [Melfa.Robot](https://github.com/PalaIndustrial/Melfa.Robot). Open points:

- whether a CR800 accepts jog commands from a PC. If not, the documented `Mxt` command is the other way, and it still has to be built;
- the format of the program directory. The app therefore asks for programs by name. Add other names under **Other names**;
- how the controller marks the end of its position list. After reading a program, check that no position is missing;
- whether port 10001 is the right one on your controller.

**Some behaviour of the programs is assumed**, because the BASIC manual could not be read in full: priorities between slots, details of `Cnt`, acceleration, and that `Ovrd` and `Spd` return to their old values after `CallP`. Use the simulated cycle time as a rough guide only.

**The station layout is partly estimated.** Pick and place points come from your `UBP.prg`. Conveyor length, sensor positions, cylinder speeds, part sizes and the notch angles are estimates that fit your programs. Alarm numbers from 9001 up belong to this simulator, not to Mitsubishi.

**Not included:** other MPS stations, PLC simulation, access from other computers, collision detection, and BASIC commands that your programs don't use. Such a command stops with its line number.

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
| `packages/controller` | Virtual controller and its Ethernet server |
| `packages/link` | Robot client (over Ethernet or in memory), stage locks and safety limits |
| `packages/host` | Handles the requests of the screens, for the local server and the website |
| `apps/server`, `apps/web` | Local server and interface. Sign-in is in `apps/server/auth.ts` |
| `apps/site` | Website: Firebase sign-in, saved programs, virtual robot in a Web Worker |

`RV2FR_PORT` changes the web port and `RV2FR_VIRTUAL_PORT` the port of the virtual controller (10001).

Robot models in `assets/rv2fr`: © Mitsubishi Electric, Apache-2.0, see the licence file there. Command formats: from Melfa.Robot, © Victor Tseng, BSD-3-Clause.
