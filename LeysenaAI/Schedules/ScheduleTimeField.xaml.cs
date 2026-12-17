using System.Globalization;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;

namespace LeysenaAI;

internal partial class ScheduleTimeField : UserControl
{
    public ScheduleTimeField()
    {
        InitializeComponent();
        Hours.ItemsSource = Numbers(24);
        Minutes.ItemsSource = Numbers(60);
        static string[] Numbers(int count) => Enumerable.Range(0, count)
            .Select(n => n.ToString("00", CultureInfo.InvariantCulture)).ToArray();
    }

    public event EventHandler? TimeChanged;
    public string Text { get => Input.Text; set => Input.Text = value; }
    internal bool IsPickerOpen => Picker.IsOpen;

    internal bool TryGetTime(out TimeOnly value)
    {
        var text = Text.Trim().Replace('：', ':');
        if (text.Length is 3 or 4 && text.All(char.IsAsciiDigit))
            text = text.Insert(text.Length - 2, ":");
        // TimeOnly can normalize 24:00 to midnight without advancing the date.
        return TimeOnly.TryParseExact(text, ["H:mm", "HH:mm"], CultureInfo.InvariantCulture, DateTimeStyles.None, out value)
            && text != "24:00";
    }

    private void Field_GotFocus(object sender, KeyboardFocusChangedEventArgs e)
    {
        if (e.NewFocus == this) Input.Focus();
    }

    private void Input_Changed(object sender, TextChangedEventArgs e)
    {
        Hint.Visibility = Text.Length == 0 ? Visibility.Visible : Visibility.Collapsed;
        TimeChanged?.Invoke(this, EventArgs.Empty);
    }

    private void Input_LostFocus(object sender, KeyboardFocusChangedEventArgs e)
    {
        if (TryGetTime(out var value)) Text = value.ToString("HH:mm", CultureInfo.InvariantCulture);
    }

    private void Input_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key == Key.F4 || e.SystemKey == Key.Down && Keyboard.Modifiers == ModifierKeys.Alt)
        {
            e.Handled = true;
            Picker.IsOpen = true;
            return;
        }
        if (Keyboard.Modifiers != ModifierKeys.None) return;
        if (e.Key == Key.Enter)
        {
            e.Handled = true;
            if (TryGetTime(out var current)) Text = current.ToString("HH:mm", CultureInfo.InvariantCulture);
            return;
        }
        if (e.Key is not (Key.Up or Key.Down) || !TryGetTime(out var time)) return;
        e.Handled = true;
        var hours = Input.SelectionStart <= Text.Length - 3;
        var step = e.Key == Key.Up ? 1 : -1;
        var value = hours ? time.AddHours(step) : new TimeOnly(time.Hour, (60 + time.Minute + step) % 60);
        Text = value.ToString("HH:mm", CultureInfo.InvariantCulture);
        Input.Select(hours ? 0 : 3, 2);
    }

    private void Open_Click(object sender, RoutedEventArgs e) => Picker.IsOpen = true;

    private void Picker_Opened(object? sender, EventArgs e)
    {
        OpenPicker.IsHitTestVisible = false;
        var current = TryGetTime(out var value) ? value : TimeOnly.FromDateTime(DateTime.Now);
        Hours.SelectedIndex = current.Hour;
        Minutes.SelectedIndex = current.Minute;
        Minutes.ScrollIntoView(Minutes.SelectedItem);
        FocusSelected(Hours);
    }

    private void Picker_Closed(object? sender, EventArgs e) => OpenPicker.IsHitTestVisible = true;

    private static void FocusSelected(ListBox list)
    {
        list.ScrollIntoView(list.SelectedItem);
        list.UpdateLayout();
        if (list.ItemContainerGenerator.ContainerFromIndex(list.SelectedIndex) is ListBoxItem row)
            row.Focus();
        else list.Focus();
    }

    private void Selection_Changed(object sender, SelectionChangedEventArgs e) =>
        Apply.Content = $"确定  {Hours.SelectedItem}:{Minutes.SelectedItem}";

    private void OnHour_Click(object sender, RoutedEventArgs e)
    {
        Minutes.SelectedIndex = 0;
        Minutes.ScrollIntoView(Minutes.SelectedItem);
    }

    private void Apply_Click(object sender, RoutedEventArgs e)
    {
        if (Hours.SelectedIndex < 0 || Minutes.SelectedIndex < 0) return;
        Text = $"{Hours.SelectedItem}:{Minutes.SelectedItem}";
        Picker.IsOpen = false;
        Input.Focus();
    }

    private void List_DoubleClick(object sender, MouseButtonEventArgs e)
    {
        if (e.OriginalSource is DependencyObject source &&
            ItemsControl.ContainerFromElement((ListBox)sender, source) is ListBoxItem)
            Apply_Click(sender, e);
    }

    private void Picker_KeyDown(object sender, KeyEventArgs e)
    {
        if (e.Key is Key.Escape or Key.F4)
        {
            e.Handled = true;
            Picker.IsOpen = false;
            Input.Focus();
        }
        else if (e.Key == Key.Enter)
        {
            e.Handled = true;
            if (OnHour.IsKeyboardFocused) OnHour_Click(sender, e);
            else Apply_Click(sender, e);
        }
        else if (e.Key is Key.Left or Key.Right)
        {
            e.Handled = true;
            FocusSelected(e.Key == Key.Left ? Hours : Minutes);
        }
    }
}
