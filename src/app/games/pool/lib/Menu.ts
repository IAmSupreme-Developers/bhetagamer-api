import { Vec2, vec } from './physics';
import { ICanvas2D } from './Canvas2D';
import { MouseState } from './Input';
import { Sprites, Sounds } from './Assets';

interface MenuLabel  { text: string; pos: Vec2; color: string; align: string; font: string; size: string; }
interface MenuButton { sprite: HTMLImageElement; hover: HTMLImageElement; pos: Vec2; cb: () => void; }

function label(text: string, pos: Vec2, color: string, font: string, size: string): MenuLabel {
  return { text, pos, color, align: 'left', font, size };
}
function button(sprite: HTMLImageElement, hover: HTMLImageElement, pos: Vec2, cb: () => void): MenuButton {
  return { sprite, hover, pos, cb };
}
function isOver(btn: MenuButton, mouse: MouseState): boolean {
  const { x, y } = mouse.position;
  return x > btn.pos.x && x < btn.pos.x + btn.sprite.width &&
         y > btn.pos.y && y < btn.pos.y + btn.sprite.height;
}

export class Menu {
  active = false;
  private labels:  MenuLabel[]  = [];
  private buttons: MenuButton[] = [];
  private bg?:     HTMLImageElement;
  sound?:          HTMLAudioElement;

  init(bg: HTMLImageElement, labels: MenuLabel[], buttons: MenuButton[], sound?: HTMLAudioElement) {
    this.bg = bg; this.labels = labels; this.buttons = buttons; this.sound = sound;
  }

  load(soundOn: boolean) {
    this.active = true;
    if (this.sound && soundOn) {
      this.sound.currentTime = 0;
      this.sound.volume = 0.8;
      this.sound.play().catch((err) => console.warn('[Menu] sound play failed:', err));
    }
  }

  handleInput(mouse: MouseState, c: ICanvas2D) {
    let cursor = 'auto';
    for (const btn of this.buttons) {
      if (isOver(btn, mouse)) {
        cursor = 'pointer';
        if (mouse.left.pressed) btn.cb();
      }
    }
    c.canvas.style.cursor = cursor;
  }

  draw(c: ICanvas2D, mouse: MouseState) {
    if (this.bg) c.drawImage(this.bg, vec(0, 0), 0, 1, vec(0, 0));
    for (const l of this.labels)
      c.drawText(l.text, l.pos, vec(0, 0), l.color, l.align, l.font, l.size);
    for (const btn of this.buttons) {
      const hovered = isOver(btn, mouse);
      c.drawImage(hovered ? btn.hover : btn.sprite, btn.pos, 0, hovered ? 1 : 0.98);
    }
  }

  setButtons(buttons: MenuButton[]) { this.buttons = buttons; }
  setLabels(labels: MenuLabel[])    { this.labels  = labels;  }
}

export function buildMainMenu(
  sp: Sprites, snd: Sounds, menu: Menu, inGame: boolean,
  onPVP: () => void,
  onPVC: (iter: number) => void,
  onContinue: () => void,
  onToggleSound: () => void,
) {
  const mainLabels = [
    label('Classic 8-Ball',          vec(100,  0),   'white', 'Bookman', '100px'),
    label('© 2018 Chen Shmilovich',  vec(1250, 700), 'white', 'Bookman', '20px'),
  ];

  const muteBtn = button(sp.muteButton, sp.muteButtonHover, vec(1430, 10), () => {
    onToggleSound();
    // Swap sprite based on new mute state
    const muted = menu.sound ? menu.sound.volume === 0 : false;
    muteBtn.sprite = muted ? sp.muteButtonPressed      : sp.muteButton;
    muteBtn.hover  = muted ? sp.muteButtonPressedHover : sp.muteButtonHover;
  });

  const backBtn = button(sp.backButton, sp.backButtonHover, vec(100, 150), () => {
    menu.setLabels(mainLabels);
    menu.setButtons(mainButtons);
  });

  const diffButtons: MenuButton[] = [
    button(sp.easyButton,   sp.easyButtonHover,   vec(200, 150), () => onPVC(30)),
    button(sp.mediumButton, sp.mediumButtonHover, vec(200, 300), () => onPVC(50)),
    button(sp.hardButton,   sp.hardButtonHover,   vec(200, 450), () => onPVC(100)),
    button(sp.insaneButton, sp.insaneButtonHover, vec(200, 600), () => onPVC(700)),
    muteBtn, backBtn,
  ];

  const mainButtons: MenuButton[] = [];
  if (inGame) {
    mainButtons.push(button(sp.continueButton, sp.continueButtonHover, vec(200, 200), () => {
      menu.active = false;
      if (menu.sound) snd.fadeOut(menu.sound);
      onContinue();
    }));
  }
  mainButtons.push(
    button(sp.twoPlayersButton, sp.twoPlayersButtonHover, vec(200, inGame ? 400 : 200), () => {
      menu.active = false;
      if (menu.sound) snd.fadeOut(menu.sound);
      onPVP();
    }),
    button(sp.onePlayersButton, sp.onePlayersButtonHover, vec(200, inGame ? 600 : 400), () => {
      menu.setLabels([
        label('Choose Difficulty',       vec(100,  0),   'white', 'Bookman', '100px'),
        label('© 2018 Chen Shmilovich', vec(1250, 700), 'white', 'Bookman', '20px'),
      ]);
      menu.setButtons(diffButtons);
    }),
    muteBtn,
  );

  menu.init(sp.mainMenuBackground, mainLabels, mainButtons, snd.jazzTune);
}
